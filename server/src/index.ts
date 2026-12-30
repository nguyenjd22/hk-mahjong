import express from 'express';
import http from 'node:http';
import cors from 'cors';
import { Server } from 'socket.io';
import type { DiscardEntry, RoomStateView, Tile } from '@hk-mahjong/shared';
import { createFullDeck, shuffle } from './tiles.js';

interface ServerPlayer {
  playerId: string;
  socketId: string | null;
  name: string;
  seatIndex: number;
  connected: boolean;
  hand: Tile[];
}

interface Room {
  roomCode: string;
  phase: 'lobby' | 'playing';
  hostPlayerId: string;
  players: ServerPlayer[];
  wall: Tile[];
  discards: DiscardEntry[];
  turnSeatIndex: number;
  turnPhase: 'draw' | 'discard';
}

const rooms = new Map<string, Room>();

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

/**
 * Builds a filtered view of the room for one specific player.
 * Crucial for Mahjong: each player only receives their own hidden hand.
 */
function buildViewForPlayer(room: Room, playerId: string): RoomStateView {
  const me = room.players.find((p) => p.playerId === playerId);
  return {
    roomCode: room.roomCode,
    phase: room.phase,
    hostPlayerId: room.hostPlayerId,
    players: room.players.map((p) => ({
      playerId: p.playerId,
      name: p.name,
      seatIndex: p.seatIndex,
      connected: p.connected,
      handCount: p.hand.length,
    })),
    myPlayerId: playerId,
    myHand: me ? me.hand : [],
    turnSeatIndex: room.turnSeatIndex,
    turnPhase: room.turnPhase,
    wallRemaining: room.wall.length,
    discards: room.discards,
  };
}

function broadcastRoomState(io: Server, room: Room) {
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

      const room: Room = {
        roomCode,
        phase: 'lobby',
        hostPlayerId: playerId,
        players: [
          {
            playerId,
            socketId: socket.id,
            name: trimmedName,
            seatIndex: 0,
            connected: true,
            hand: [],
          },
        ],
        wall: [],
        discards: [],
        turnSeatIndex: 0,
        turnPhase: 'draw',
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

      // Check if this player is reconnecting (e.g. after refreshing or locking phone)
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
        hand: [],
      });

      currentRoomCode = code;
      currentPlayerId = playerId;
      socket.join(code);

      console.log(`[join_room] room=${code} player=${trimmedName} seat=${seatIndex}`);
      callback?.({ ok: true });
      broadcastRoomState(io, room);
    }
  );

  socket.on('start_game', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostPlayerId !== currentPlayerId) return;
    if (room.players.length < 2) return; // Allow 2-4 players in Stage 1 for easy testing

    room.wall = shuffle(createFullDeck());
    room.discards = [];
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard'; // Dealer (East) starts with 14 tiles and discards first

    for (const player of room.players) {
      const count = player.seatIndex === 0 ? 14 : 13;
      player.hand = room.wall.splice(0, count);
    }

    console.log(`[start_game] room=${room.roomCode} players=${room.players.length}`);
    broadcastRoomState(io, room);
  });

  socket.on('draw_tile', () => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing' || room.turnPhase !== 'draw') return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    if (!player || player.seatIndex !== room.turnSeatIndex) return;
    if (room.wall.length === 0) return;

    const drawn = room.wall.shift()!;
    player.hand.push(drawn);
    room.turnPhase = 'discard';

    console.log(`[draw_tile] room=${room.roomCode} player=${player.name} tile=${drawn.label}`);
    broadcastRoomState(io, room);
  });

  socket.on('discard_tile', ({ tileId }: { tileId: string }) => {
    if (!currentRoomCode || !currentPlayerId) return;
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing' || room.turnPhase !== 'discard') return;

    const player = room.players.find((p) => p.playerId === currentPlayerId);
    if (!player || player.seatIndex !== room.turnSeatIndex) return;

    const idx = player.hand.findIndex((t) => t.id === tileId);
    if (idx === -1) return;

    const [discarded] = player.hand.splice(idx, 1);
    room.discards.push({
      tile: discarded,
      playerId: player.playerId,
      playerName: player.name,
    });

    // Advance turn to the next seated player
    room.turnSeatIndex = (room.turnSeatIndex + 1) % room.players.length;
    room.turnPhase = 'draw';

    console.log(`[discard_tile] room=${room.roomCode} player=${player.name} tile=${discarded.label}`);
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
