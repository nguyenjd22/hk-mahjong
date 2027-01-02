import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import { Server } from 'socket.io';
import type { ClaimActionType, HouseRules } from '@hk-mahjong/shared';
import {
  addBotToRoom,
  buildRoomSummary,
  buildViewForPlayer,
  createDefaultRules,
  declareSelfDrawWin,
  declareSelfKong,
  discardTile,
  drawTile,
  findReconnectPlayer,
  removeBotFromRoom,
  setNoPongKong,
  startGame,
  STARTING_MONEY,
  submitClaim,
  updateRules,
  type EngineRoom,
} from './engine.js';
import { chooseBotClaimAction, chooseBotTurnAction } from './bot.js';

const rooms = new Map<string, EngineRoom>();
const botTimers = new Map<string, NodeJS.Timeout>();

function clearBotTimer(roomCode: string) {
  const existing = botTimers.get(roomCode);
  if (existing) {
    clearTimeout(existing);
    botTimers.delete(roomCode);
  }
}

function broadcastRoomsList(io: Server) {
  const summaries = [...rooms.values()].map(buildRoomSummary);
  io.emit('rooms_list', summaries);
}

function scheduleBotActionIfNeeded(io: Server, room: EngineRoom) {
  clearBotTimer(room.roomCode);
  if (room.phase !== 'playing') return;

  // 1) Check if any bot has an un-responded claim
  if (room.turnPhase === 'claim' && room.pendingClaim) {
    const botId = [...room.pendingClaim.eligible.keys()].find((pid) => {
      if (room.pendingClaim!.responses.has(pid)) return false;
      const p = room.players.find((pl) => pl.playerId === pid);
      return Boolean(p?.isBot);
    });

    if (botId) {
      const timer = setTimeout(() => {
        botTimers.delete(room.roomCode);
        const current = rooms.get(room.roomCode);
        if (!current || current.phase !== 'playing') return;
        const choice = chooseBotClaimAction(current, botId);
        const res = submitClaim(current, botId, choice.action, choice.chowHandTileIds);
        if (res.ok) {
          const bot = current.players.find((p) => p.playerId === botId);
          console.log(
            `[bot_claim] room=${current.roomCode} bot=${bot?.name} action=${choice.action}`
          );
          broadcastRoomState(io, current);
          if (rooms.get(room.roomCode)?.phase === 'round_over') broadcastRoomsList(io);
        }
      }, 450);
      botTimers.set(room.roomCode, timer);
    }
    return;
  }

  // 2) Check if the active turn player is a bot
  const activePlayer = room.players.find((p) => p.seatIndex === room.turnSeatIndex);
  if (!activePlayer || !activePlayer.isBot) return;

  const timer = setTimeout(() => {
    botTimers.delete(room.roomCode);
    const current = rooms.get(room.roomCode);
    if (!current || current.phase !== 'playing') return;

    const decision = chooseBotTurnAction(current, activePlayer.playerId);
    if (!decision) return;

    let ok = false;
    if (decision.type === 'draw') {
      ok = drawTile(current, activePlayer.playerId).ok;
    } else if (decision.type === 'win') {
      ok = declareSelfDrawWin(current, activePlayer.playerId).ok;
    } else if (decision.type === 'self_kong') {
      ok = declareSelfKong(current, activePlayer.playerId, decision.tileKey).ok;
    } else if (decision.type === 'discard') {
      ok = discardTile(current, activePlayer.playerId, decision.tileId).ok;
    }

    if (ok) {
      console.log(
        `[bot_turn] room=${current.roomCode} bot=${activePlayer.name} action=${decision.type}`
      );
      broadcastRoomState(io, current);
      if (rooms.get(room.roomCode)?.phase === 'round_over') broadcastRoomsList(io);
    }
  }, 650);
  botTimers.set(room.roomCode, timer);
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
  scheduleBotActionIfNeeded(io, room);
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
  socket.emit('rooms_list', [...rooms.values()].map(buildRoomSummary));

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
            isBot: false,
            seatIndex: 0,
            connected: true,
            money: STARTING_MONEY,
            hand: [],
            flowers: [],
            melds: [],
            lastDrawnTileId: null,
            noPongKong: false,
          },
        ],
        wall: [],
        discards: [],
        turnSeatIndex: 0,
        turnPhase: 'draw',
        lastDrawnFlower: null,
        canSelfDrawNow: false,
        lastDrawWasReplacement: false,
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
      broadcastRoomsList(io);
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

      const reconnect = findReconnectPlayer(room, playerId, name);
      if (reconnect) {
        const existing = reconnect.player;
        existing.socketId = socket.id;
        existing.connected = true;
        if (name.trim()) existing.name = name.trim();
        currentRoomCode = code;
        currentPlayerId = playerId;
        socket.join(code);
        console.log(
          `[reconnect] room=${code} player=${existing.name} byName=${reconnect.reclaimedByName}`
        );
        callback?.({ ok: true });
        broadcastRoomState(io, room);
        broadcastRoomsList(io);
        return;
      }

      if (room.phase !== 'lobby') {
        callback?.({
          ok: false,
          error:
            'Game has already started. To rejoin an offline seat, enter the exact username of a disconnected (🔴) player.',
        });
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
        isBot: false,
        seatIndex,
        connected: true,
        money: STARTING_MONEY,
        hand: [],
        flowers: [],
        melds: [],
        lastDrawnTileId: null,
        noPongKong: false,
      });

      currentRoomCode = code;
      currentPlayerId = playerId;
      socket.join(code);

      console.log(`[join_room] room=${code} player=${trimmedName} seat=${seatIndex}`);
      callback?.({ ok: true });
      broadcastRoomState(io, room);
      broadcastRoomsList(io);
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

  socket.on('add_bot', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = addBotToRoom(room, currentPlayerId);
    if (!res.ok) return;

    console.log(`[add_bot] room=${room.roomCode} bot=${res.bot?.name}`);
    broadcastRoomState(io, room);
    broadcastRoomsList(io);
  });

  socket.on('remove_bot', ({ botPlayerId }: { botPlayerId: string }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = removeBotFromRoom(room, currentPlayerId, botPlayerId);
    if (!res.ok) return;

    console.log(`[remove_bot] room=${room.roomCode} botId=${botPlayerId}`);
    broadcastRoomState(io, room);
    broadcastRoomsList(io);
  });

  socket.on('start_game', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostPlayerId !== currentPlayerId) return;

    const res = startGame(room);
    if (!res.ok) return;

    console.log(`[start_game] room=${room.roomCode} players=${room.players.length}`);
    broadcastRoomState(io, room);
    broadcastRoomsList(io);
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
    broadcastRoomsList(io);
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
    broadcastRoomState(io, room);
  });

  socket.on('set_no_pong_kong', ({ enabled }: { enabled: boolean }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const res = setNoPongKong(room, currentPlayerId, enabled);
    if (!res.ok) return;

    broadcastRoomState(io, room);
  });

  socket.on(
    'request_hint',
    (callback?: (res: { ok: boolean; message?: string; tileId?: string }) => void) => {
      if (!currentRoomCode || !currentPlayerId) {
        callback?.({ ok: false });
        return;
      }
      const room = rooms.get(currentRoomCode);
      if (!room || room.phase !== 'playing' || !room.rules.allowHints) {
        callback?.({ ok: false });
        return;
      }
      const player = room.players.find((p) => p.playerId === currentPlayerId);
      if (!player) {
        callback?.({ ok: false });
        return;
      }

      // 1) Active claim prompt for this player
      if (
        room.turnPhase === 'claim' &&
        room.pendingClaim &&
        room.pendingClaim.eligible.has(currentPlayerId) &&
        !room.pendingClaim.responses.has(currentPlayerId)
      ) {
        const choice = chooseBotClaimAction(room, currentPlayerId);
        let label = 'Pass';
        if (choice.action === 'win') label = 'Win!';
        else if (choice.action === 'kong') label = 'Kong!';
        else if (choice.action === 'pong') label = 'Pong!';
        else if (choice.action === 'chow' && choice.chowHandTileIds) {
          const opt = room.pendingClaim.eligible
            .get(currentPlayerId)
            ?.chowOptions.find(
              (o) =>
                o.handTileIds[0] === choice.chowHandTileIds![0] &&
                o.handTileIds[1] === choice.chowHandTileIds![1]
            );
          label = opt ? `Chow (${opt.label})` : 'Chow';
        }
        callback?.({ ok: true, message: `Bot recommends: ${label}` });
        return;
      }

      // 2) Active turn for this player
      if (player.seatIndex === room.turnSeatIndex) {
        const decision = chooseBotTurnAction(room, currentPlayerId);
        if (!decision) {
          callback?.({ ok: true, message: 'No action needed right now.' });
          return;
        }
        if (decision.type === 'draw') {
          callback?.({
            ok: true,
            message:
              room.turnPhase === 'replacement_draw'
                ? 'Bot recommends: Draw from Back Wall (Bou Fa)'
                : 'Bot recommends: Draw Tile',
          });
          return;
        }
        if (decision.type === 'win') {
          callback?.({ ok: true, message: 'Bot recommends: Declare Self-Draw Win!' });
          return;
        }
        if (decision.type === 'self_kong') {
          const opt = player.hand.find((t) => `${t.suit}:${t.value}` === decision.tileKey);
          callback?.({
            ok: true,
            message: `Bot recommends: Declare Kong (${opt?.label ?? decision.tileKey})`,
          });
          return;
        }
        if (decision.type === 'discard') {
          const tile = player.hand.find((t) => t.id === decision.tileId);
          callback?.({
            ok: true,
            message: `Bot recommends discarding: ${tile?.label ?? 'tile'}`,
            tileId: decision.tileId,
          });
          return;
        }
      }

      callback?.({ ok: true, message: 'Wait for your turn or a claim to get a hint.' });
    }
  );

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
      broadcastRoomState(io, room);
      if (room.phase === 'round_over') {
        broadcastRoomsList(io);
      }
    }
  );

  socket.on('delete_room', ({ roomCode }: { roomCode: string }) => {
    const code = roomCode.trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return;
    // Allow deleting any room where no human player is currently online
    if (room.players.some((p) => !p.isBot && p.connected)) return;
    clearBotTimer(code);
    rooms.delete(code);
    console.log(`[delete_room] deleted room=${code}`);
    broadcastRoomsList(io);
  });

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
      if (room.players.length === 0 || room.players.every((p) => p.isBot)) {
        clearBotTimer(code);
        rooms.delete(code);
        console.log(`[leave_room] deleted empty lobby=${code}`);
        broadcastRoomsList(io);
        return;
      }
      if (room.hostPlayerId === pid) {
        const nextHuman = room.players.find((p) => !p.isBot) ?? room.players[0];
        room.hostPlayerId = nextHuman.playerId;
      }
    } else {
      // Keep active/paused games in memory so players can resume later from the Home screen
      const player = room.players.find((p) => p.playerId === pid);
      if (player) {
        player.connected = false;
        player.socketId = null;
      }
    }

    console.log(`[leave_room] room=${code} playerId=${pid}`);
    broadcastRoomState(io, room);
    broadcastRoomsList(io);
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
      broadcastRoomsList(io);
    }
  });
});

const PORT = Number(process.env.PORT) || 3001;
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`HK Mahjong server listening on http://localhost:${PORT}`);
});
