import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import { Server } from 'socket.io';
import type { ClaimActionType, HouseRules } from '@hk-mahjong/shared';
import {
  buildViewForPlayer,
  callWait,
  createDefaultRules,
  declareSelfDrawWin,
  declareSelfKong,
  discardTile,
  drawTile,
  expireDiscardBuffer,
  setAutoPass,
  startGame,
  STARTING_MONEY,
  submitClaim,
  updateRules,
  type EngineRoom,
} from './engine.js';

const rooms = new Map<string, EngineRoom>();
const roomTimers = new Map<string, NodeJS.Timeout>();

function clearRoomTimer(roomCode: string) {
  const existing = roomTimers.get(roomCode);
  if (existing) {
    clearTimeout(existing);
    roomTimers.delete(roomCode);
  }
}

function syncRoomBufferTimer(io: Server, room: EngineRoom) {
  clearRoomTimer(room.roomCode);
  if (room.phase !== 'playing' || room.bufferEndsAt === null || room.bufferPausedBy.length > 0) {
    return;
  }
  const delay = Math.max(0, room.bufferEndsAt - Date.now());
  const timer = setTimeout(() => {
    roomTimers.delete(room.roomCode);
    const current = rooms.get(room.roomCode);
    if (!current) return;
    const res = expireDiscardBuffer(current);
    if (res.changed) {
      broadcastRoomState(io, current);
    }
  }, delay);
  roomTimers.set(room.roomCode, timer);
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function broadcastRoomState(io: Server, room: EngineRoom) {
  for (const player of room.players) {
    if (player.socketId && player.connected) {
      io.to(player.socketId).emit('room_state', buildViewForPlayer(room, player.playerId));
    }
  }
}

const app = express();
app.use(cors());

app.get('/health', (_req, res) => {
  res.json({ ok: true, activeRooms: rooms.size });
});

// In production (e.g. Render), serve the built React frontend from client/dist
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistPath = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/socket.io')) {
      res.sendFile(path.join(clientDistPath, 'index.html'));
      return;
    }
    next();
  });
}

const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: '*',
  },
});

io.on('connection', (socket) => {
  console.log(`[connect] socket=${socket.id}`);

  let currentRoomCode: string | null = null;
  let currentPlayerId: string | null = null;

  socket.on(
    'create_room',
    (
      { playerId, name }: { playerId: string; name: string },
      callback?: (res: { ok: boolean; roomCode?: string; error?: string }) => void
    ) => {
      const roomCode = generateRoomCode();
      const trimmedName = name.trim() || 'Player 1';

      const room: EngineRoom = {
        roomCode,
        phase: 'lobby',
        hostPlayerId: playerId,
        rules: createDefaultRules(),
        roundWind: 'E',
        roundNumber: 1,
        dealerSeatIndex: 0,
        players: [
          {
            playerId,
            socketId: socket.id,
            name: trimmedName,
            seatIndex: 0,
            connected: true,
            money: STARTING_MONEY,
            hand: [],
            flowers: [],
            melds: [],
            lastDrawnTileId: null,
            autoPass: false,
          },
        ],
        wall: [],
        discards: [],
        turnSeatIndex: 0,
        turnPhase: 'draw',
        lastDrawnFlower: null,
        canSelfDrawNow: false,
        lastDrawWasReplacement: false,
        bufferEndsAt: null,
        bufferPausedBy: [],
        pendingClaim: null,
        roundResult: null,
        lastEvent: null,
      };

      rooms.set(roomCode, room);
      currentRoomCode = roomCode;
      currentPlayerId = playerId;
      socket.join(roomCode);

      console.log(`[create_room] room=${roomCode} host=${trimmedName}`);
      callback?.({ ok: true, roomCode });
      broadcastRoomState(io, room);
    }
  );

  socket.on(
    'join_room',
    (
      { roomCode, playerId, name }: { roomCode: string; playerId: string; name: string },
      callback?: (res: { ok: boolean; error?: string }) => void
    ) => {
      const code = roomCode.trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        callback?.({ ok: false, error: `Room "${code}" not found.` });
        return;
      }

      const existing = room.players.find((p) => p.playerId === playerId);
      if (existing) {
        existing.socketId = socket.id;
        existing.connected = true;
        if (name.trim()) existing.name = name.trim();
        currentRoomCode = code;
        currentPlayerId = playerId;
        socket.join(code);
        console.log(`[reconnect] room=${code} player=${existing.name}`);
        callback?.({ ok: true });
        broadcastRoomState(io, room);
        return;
      }

      if (room.phase !== 'lobby') {
        callback?.({ ok: false, error: 'Game has already started.' });
        return;
      }
      if (room.players.length >= 4) {
        callback?.({ ok: false, error: 'Room is full (4/4 players).' });
        return;
      }

      const seatIndex = room.players.length;
      const trimmedName = name.trim() || `Player ${seatIndex + 1}`;
      room.players.push({
        playerId,
        socketId: socket.id,
        name: trimmedName,
        seatIndex,
        connected: true,
        money: STARTING_MONEY,
        hand: [],
        flowers: [],
        melds: [],
        lastDrawnTileId: null,
        autoPass: false,
      });

      currentRoomCode = code;
      currentPlayerId = playerId;
      socket.join(code);

      console.log(`[join_room] room=${code} player=${trimmedName} seat=${seatIndex}`);
      callback?.({ ok: true });
      broadcastRoomState(io, room);
    }
  );

  socket.on('update_rules', (patch: Partial<HouseRules>) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = updateRules(room, currentPlayerId, patch);
    if (!res.ok) return;

    console.log(`[update_rules] room=${room.roomCode} rules=${JSON.stringify(room.rules)}`);
    broadcastRoomState(io, room);
  });

  socket.on('start_game', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostPlayerId !== currentPlayerId) return;

    const res = startGame(room);
    if (!res.ok) return;

    clearRoomTimer(room.roomCode);
    console.log(`[start_game] room=${room.roomCode} players=${room.players.length}`);
    broadcastRoomState(io, room);
  });

  socket.on('declare_win', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = declareSelfDrawWin(room, currentPlayerId);
    if (!res.ok) return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    console.log(
      `[declare_win] room=${room.roomCode} player=${player?.name} faan=${res.score?.cappedFaan}`
    );
    broadcastRoomState(io, room);
  });

  socket.on('declare_self_kong', ({ tileKey }: { tileKey: string }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = declareSelfKong(room, currentPlayerId, tileKey);
    if (!res.ok) return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    console.log(
      `[declare_self_kong] room=${room.roomCode} player=${player?.name} kind=${res.kind} tile=${res.label}`
    );
    broadcastRoomState(io, room);
  });

  socket.on('set_auto_pass', ({ enabled }: { enabled: boolean }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = setAutoPass(room, currentPlayerId, enabled);
    if (!res.ok) return;

    broadcastRoomState(io, room);
  });

  socket.on('draw_tile', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = drawTile(room, currentPlayerId);
    if (!res.ok) return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    console.log(
      `[draw_tile] room=${room.roomCode} player=${player?.name} tile=${res.drawn?.label ?? 'none'} flowers=${res.flowersDrawn?.length ?? 0}`
    );
    broadcastRoomState(io, room);
  });

  socket.on('discard_tile', ({ tileId }: { tileId: string }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = discardTile(room, currentPlayerId, tileId);
    if (!res.ok) return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    console.log(
      `[discard_tile] room=${room.roomCode} player=${player?.name} tile=${res.discarded?.label} nextPhase=${room.turnPhase}`
    );
    syncRoomBufferTimer(io, room);
    broadcastRoomState(io, room);
  });

  socket.on('call_wait', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = callWait(room, currentPlayerId);
    if (!res.ok) return;

    clearRoomTimer(room.roomCode);
    console.log(`[call_wait] room=${room.roomCode} player=${res.playerName}`);
    broadcastRoomState(io, room);
  });

  socket.on(
    'submit_claim',
    ({ action, chowHandTileIds }: { action: ClaimActionType; chowHandTileIds?: [string, string] }) => {
      if (!currentRoomCode || !currentPlayerId) return;
      const room = rooms.get(currentRoomCode);
      if (!room) return;

      const res = submitClaim(room, currentPlayerId, action, chowHandTileIds);
      if (!res.ok) return;

      const player = room.players.find((p) => p.playerId === currentPlayerId);
      console.log(
        `[submit_claim] room=${room.roomCode} player=${player?.name} action=${action} resolved=${res.resolved}`
      );
      syncRoomBufferTimer(io, room);
      broadcastRoomState(io, room);
    }
  );

  socket.on('leave_room', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    const code = currentRoomCode;
    const pid = currentPlayerId;
    socket.leave(code);
    currentRoomCode = null;
    currentPlayerId = null;

    if (!room) return;

    if (room.phase === 'lobby') {
      room.players = room.players.filter((p) => p.playerId !== pid);
      room.players.forEach((p, idx) => {
        p.seatIndex = idx;
      });
      if (room.players.length === 0) {
        clearRoomTimer(code);
        rooms.delete(code);
        console.log(`[leave_room] deleted empty room=${code}`);
        return;
      }
      if (room.hostPlayerId === pid) {
        room.hostPlayerId = room.players[0].playerId;
      }
    } else {
      const player = room.players.find((p) => p.playerId === pid);
      if (player) {
        player.connected = false;
        player.socketId = null;
      }
      if (room.players.every((p) => !p.connected)) {
        clearRoomTimer(code);
        rooms.delete(code);
        console.log(`[leave_room] deleted abandoned room=${code}`);
        return;
      }
    }

    console.log(`[leave_room] room=${code} playerId=${pid}`);
    broadcastRoomState(io, room);
  });

  socket.on('disconnect', () => {
    console.log(`[disconnect] socket=${socket.id}`);
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    if (player && player.socketId === socket.id) {
      player.connected = false;
      broadcastRoomState(io, room);
    }
  });
});

const PORT = Number(process.env.PORT) || 3001;
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`HK Mahjong server listening on http://localhost:${PORT}`);
});
