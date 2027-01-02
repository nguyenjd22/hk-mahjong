import type {
  ChowOption,
  ClaimActionType,
  ClaimOptionsForPlayer,
  DiscardEntry,
  HouseRules,
  Meld,
  PlayerPayout,
  RoomStateView,
  RoomSummary,
  RoundResult,
  ScoreResult,
  SelfKongOption,
  Suit,
  Tile,
  WindValue,
} from '@hk-mahjong/shared';
import { createFullDeck, shuffle } from './tiles.js';
import {
  calculateVisibleFaan,
  DEFAULT_HOUSE_RULES,
  evaluateWinningHand,
  getPayoutAmounts,
  STARTING_MONEY,
} from './scoring.js';

export { STARTING_MONEY };

export interface EnginePlayer {
  playerId: string;
  socketId: string | null;
  name: string;
  isBot: boolean;
  seatIndex: number;
  connected: boolean;
  money: number;
  hand: Tile[];
  flowers: Tile[];
  melds: Meld[];
  lastDrawnTileId: string | null;
  noPongKong: boolean;
}

export interface EligibleClaim {
  canWin: boolean;
  winPreview: ScoreResult | null;
  canPong: boolean;
  canKong: boolean;
  chowOptions: ChowOption[];
}

export interface ClaimChoice {
  action: ClaimActionType;
  chowHandTileIds?: [string, string];
}

export interface PendingClaim {
  discardTile: Tile;
  discarderSeatIndex: number;
  discarderName: string;
  /** Map of playerId -> what they are allowed to claim */
  eligible: Map<string, EligibleClaim>;
  /** Map of playerId -> the choice they submitted */
  responses: Map<string, ClaimChoice>;
}

const WIND_SEQUENCE: WindValue[] = ['E', 'S', 'W', 'N'];

export interface EngineRoom {
  roomCode: string;
  phase: 'lobby' | 'playing' | 'round_over';
  hostPlayerId: string;
  rules: HouseRules;
  roundWind: WindValue;
  roundNumber: number;
  dealerSeatIndex: number;
  players: EnginePlayer[];
  wall: Tile[];
  discards: DiscardEntry[];
  turnSeatIndex: number;
  turnPhase: 'draw' | 'replacement_draw' | 'discard' | 'claim';
  /** Set when a player just drew a flower and must draw a replacement from the back of the wall */
  lastDrawnFlower: Tile | null;
  /** True only when the active player just drew/dealt/kong-replaced (eligible for Self-Draw Win) */
  canSelfDrawNow: boolean;
  /** True if the current tile was drawn from the back of the wall after a Flower or Kong */
  lastDrawWasReplacement: boolean;
  pendingClaim: PendingClaim | null;
  roundResult: RoundResult | null;
  lastEvent: string | null;
}

export function getSeatWindIndex(room: EngineRoom, seatIndex: number): number {
  const count = room.players.length || 1;
  return (seatIndex - room.dealerSeatIndex + count) % count;
}

export function getSeatWind(room: EngineRoom, seatIndex: number): WindValue {
  return WIND_SEQUENCE[getSeatWindIndex(room, seatIndex) % 4];
}

export function createDefaultRules(): HouseRules {
  return { ...DEFAULT_HOUSE_RULES };
}

const SUIT_ORDER: Record<Suit, number> = {
  dots: 0,
  bamboo: 1,
  characters: 2,
  winds: 3,
  dragons: 4,
  flowers: 5,
};

const WIND_ORDER: Record<string, number> = { E: 1, S: 2, W: 3, N: 4 };
const DRAGON_ORDER: Record<string, number> = { R: 1, G: 2, W: 3 };
const FLOWER_ORDER: Record<string, number> = {
  F1: 1,
  F2: 2,
  F3: 3,
  F4: 4,
  S1: 5,
  S2: 6,
  S3: 7,
  S4: 8,
};

const SUIT_DISPLAY: Record<Suit, string> = {
  dots: 'Dots',
  bamboo: 'Bamboo',
  characters: 'Char',
  winds: 'Winds',
  dragons: 'Dragons',
  flowers: 'Flowers',
};

function tileValueRank(tile: Tile): number {
  switch (tile.suit) {
    case 'dots':
    case 'bamboo':
    case 'characters':
      return Number(tile.value);
    case 'winds':
      return WIND_ORDER[tile.value] ?? 99;
    case 'dragons':
      return DRAGON_ORDER[tile.value] ?? 99;
    case 'flowers':
      return FLOWER_ORDER[tile.value] ?? 99;
  }
}

/**
 * Sorts tiles into canonical Hong Kong Mahjong order:
 * Dots (1-9) → Bamboo (1-9) → Characters (1-9) → Winds (E/S/W/N) → Dragons (R/G/W) → Flowers.
 */
export function sortHand(tiles: Tile[]): Tile[] {
  return [...tiles].sort((a, b) => {
    const suitDiff = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (suitDiff !== 0) return suitDiff;
    const valDiff = tileValueRank(a) - tileValueRank(b);
    if (valDiff !== 0) return valDiff;
    return a.id.localeCompare(b.id);
  });
}

export function isSameTileKind(a: Tile, b: Tile): boolean {
  return a.suit === b.suit && a.value === b.value;
}

export function isSuitedTile(tile: Tile): boolean {
  return tile.suit === 'dots' || tile.suit === 'bamboo' || tile.suit === 'characters';
}

export function updateRules(
  room: EngineRoom,
  playerId: string,
  patch: Partial<HouseRules>
): { ok: boolean; error?: string } {
  if (room.phase !== 'lobby') {
    return { ok: false, error: 'Rules can only be changed in the lobby.' };
  }
  if (room.hostPlayerId !== playerId) {
    return { ok: false, error: 'Only the host can change rules.' };
  }

  if (patch.minFaan !== undefined) {
    room.rules.minFaan = Math.max(0, Math.min(patch.minFaan, room.rules.maxFaan));
  }
  if (patch.maxFaan !== undefined) {
    room.rules.maxFaan = Math.max(3, Math.min(patch.maxFaan, 13));
    if (room.rules.minFaan > room.rules.maxFaan) {
      room.rules.minFaan = room.rules.maxFaan;
    }
  }
  if (patch.allowHints !== undefined) {
    room.rules.allowHints = Boolean(patch.allowHints);
  }
  if (patch.allowSevenPairs !== undefined) {
    room.rules.allowSevenPairs = Boolean(patch.allowSevenPairs);
  }
  if (patch.allowThirteenOrphans !== undefined) {
    room.rules.allowThirteenOrphans = Boolean(patch.allowThirteenOrphans);
  }

  return { ok: true };
}

/**
 * Moves any Flower/Season tiles out of a player's hand into their public flower tray,
 * drawing replacement tiles from the back of the wall (repeating if replacements are also flowers).
 */
export function replaceFlowersForPlayer(player: EnginePlayer, wall: Tile[]): Tile[] {
  const collected: Tile[] = [];

  while (true) {
    const flowerIdx = player.hand.findIndex((t) => t.suit === 'flowers');
    if (flowerIdx === -1) break;

    const [flower] = player.hand.splice(flowerIdx, 1);
    player.flowers.push(flower);
    collected.push(flower);

    if (wall.length > 0) {
      player.hand.push(wall.pop()!);
    }
  }

  player.hand = sortHand(player.hand);
  player.flowers = sortHand(player.flowers);
  return collected;
}

function drawReplacementFromBack(player: EnginePlayer, wall: Tile[]): {
  drawn?: Tile;
  flowersDrawn: Tile[];
} {
  const flowersDrawn: Tile[] = [];
  let drawn: Tile | undefined;
  while (wall.length > 0) {
    const tile = wall.pop()!;
    if (tile.suit === 'flowers') {
      player.flowers.push(tile);
      flowersDrawn.push(tile);
    } else {
      drawn = tile;
      player.hand.push(tile);
      break;
    }
  }
  player.hand = sortHand(player.hand);
  player.flowers = sortHand(player.flowers);
  return { drawn, flowersDrawn };
}

function applyWinPayouts(
  room: EngineRoom,
  winnerPlayerId: string,
  winType: 'self_draw' | 'discard',
  cappedFaan: number,
  discarderSeatIndex?: number
): PlayerPayout[] {
  const { base, double } = getPayoutAmounts(cappedFaan);
  const deltas = new Map<string, number>();
  let totalWon = 0;

  for (const p of room.players) {
    if (p.playerId === winnerPlayerId) continue;
    const paid =
      winType === 'self_draw'
        ? double
        : p.seatIndex === discarderSeatIndex
        ? double
        : base;
    p.money -= paid;
    deltas.set(p.playerId, -paid);
    totalWon += paid;
  }

  const winner = room.players.find((p) => p.playerId === winnerPlayerId)!;
  winner.money += totalWon;
  deltas.set(winner.playerId, totalWon);

  return room.players.map((p) => ({
    playerId: p.playerId,
    name: p.name,
    delta: deltas.get(p.playerId) ?? 0,
    newBalance: p.money,
  }));
}

/**
 * Computes all distinct Chow (3-tile sequence) combinations a player can form
 * using the discarded tile plus 2 tiles from their hand.
 */
export function getChowOptions(hand: Tile[], discard: Tile): ChowOption[] {
  if (!isSuitedTile(discard)) return [];
  const v = Number(discard.value);
  const patterns: Array<[number, number, [number, number, number]]> = [];

  if (v >= 3) patterns.push([v - 2, v - 1, [v - 2, v - 1, v]]);
  if (v >= 2 && v <= 8) patterns.push([v - 1, v + 1, [v - 1, v, v + 1]]);
  if (v <= 7) patterns.push([v + 1, v + 2, [v, v + 1, v + 2]]);

  const options: ChowOption[] = [];
  for (const [needA, needB, seq] of patterns) {
    const tileA = hand.find((t) => t.suit === discard.suit && Number(t.value) === needA);
    const tileB = hand.find((t) => t.suit === discard.suit && Number(t.value) === needB);
    if (tileA && tileB) {
      options.push({
        handTileIds: [tileA.id, tileB.id],
        label: `${seq.join('-')} ${SUIT_DISPLAY[discard.suit]}`,
      });
    }
  }
  return options;
}

export function getSelfDrawWinPreview(room: EngineRoom, player: EnginePlayer): ScoreResult | null {
  if (
    room.phase !== 'playing' ||
    room.turnPhase !== 'discard' ||
    room.turnSeatIndex !== player.seatIndex ||
    !room.canSelfDrawNow
  ) {
    return null;
  }

  return evaluateWinningHand({
    concealedTiles: player.hand,
    exposedMelds: player.melds,
    flowers: player.flowers,
    seatIndex: getSeatWindIndex(room, player.seatIndex),
    roundWind: room.roundWind,
    isSelfDraw: true,
    isReplacementWin: room.lastDrawWasReplacement,
    rules: room.rules,
  });
}

export function getSelfKongOptions(room: EngineRoom, player: EnginePlayer): SelfKongOption[] {
  if (
    room.phase !== 'playing' ||
    room.turnPhase !== 'discard' ||
    room.turnSeatIndex !== player.seatIndex ||
    room.wall.length === 0
  ) {
    return [];
  }

  const options: SelfKongOption[] = [];
  const counts = new Map<string, Tile[]>();
  for (const tile of player.hand) {
    const key = `${tile.suit}:${tile.value}`;
    const list = counts.get(key) ?? [];
    list.push(tile);
    counts.set(key, list);
  }

  // 1) Concealed Kong (An Kong): 4 identical tiles in hand
  for (const [key, list] of counts.entries()) {
    if (list.length === 4) {
      options.push({
        kind: 'concealed',
        tileKey: key,
        label: list[0].label,
        sampleTile: list[0],
      });
    }
  }

  // 2) Promoted Kong (Gaa Gong): 4th copy of an existing exposed Pong
  for (const meld of player.melds) {
    if (meld.type !== 'pong' || meld.tiles.length === 0) continue;
    const key = `${meld.tiles[0].suit}:${meld.tiles[0].value}`;
    const matchingInHand = counts.get(key);
    if (matchingInHand && matchingInHand.length >= 1) {
      options.push({
        kind: 'promoted',
        tileKey: key,
        label: matchingInHand[0].label,
        sampleTile: matchingInHand[0],
      });
    }
  }

  return options;
}

export function declareSelfKong(
  room: EngineRoom,
  playerId: string,
  tileKey: string
): { ok: boolean; error?: string; kind?: 'concealed' | 'promoted'; label?: string } {
  if (room.phase !== 'playing' || room.turnPhase !== 'discard') {
    return { ok: false, error: 'Not in discard phase.' };
  }
  const player = room.players.find((p) => p.playerId === playerId);
  if (!player || player.seatIndex !== room.turnSeatIndex) {
    return { ok: false, error: 'Not your turn.' };
  }

  const option = getSelfKongOptions(room, player).find((o) => o.tileKey === tileKey);
  if (!option) {
    return { ok: false, error: 'Invalid Self-Kong selection.' };
  }

  if (option.kind === 'concealed') {
    const taken: Tile[] = [];
    for (let i = player.hand.length - 1; i >= 0; i--) {
      if (`${player.hand[i].suit}:${player.hand[i].value}` === tileKey) {
        taken.push(player.hand.splice(i, 1)[0]);
      }
    }
    player.melds.push({
      type: 'kong',
      tiles: sortHand(taken),
      fromSeatIndex: player.seatIndex,
      concealed: true,
    });
  } else {
    const idx = player.hand.findIndex((t) => `${t.suit}:${t.value}` === tileKey);
    const [fourth] = player.hand.splice(idx, 1);
    const meld = player.melds.find(
      (m) => m.type === 'pong' && `${m.tiles[0].suit}:${m.tiles[0].value}` === tileKey
    )!;
    meld.type = 'kong';
    meld.tiles = sortHand([...meld.tiles, fourth]);
  }

  const { drawn } = drawReplacementFromBack(player, room.wall);
  if (!drawn) {
    player.lastDrawnTileId = null;
    room.phase = 'round_over';
    room.roundResult = { type: 'draw' };
    room.lastEvent = 'Wall exhausted — Draw round (Lau Guk)';
    return { ok: true, kind: option.kind, label: option.label };
  }

  player.lastDrawnTileId = drawn.id;
  room.turnPhase = 'discard';
  room.canSelfDrawNow = true;
  room.lastDrawWasReplacement = true;
  room.lastEvent = `${player.name} declared ${
    option.kind === 'concealed' ? 'Concealed Kong' : 'Kong'
  } on ${option.label}`;

  return { ok: true, kind: option.kind, label: option.label };
}

export function getEligibleClaims(
  room: EngineRoom,
  discarderSeatIndex: number,
  discardTile: Tile
): Map<string, EligibleClaim> {
  const eligible = new Map<string, EligibleClaim>();
  const nextSeatIndex = (discarderSeatIndex + 1) % room.players.length;

  for (const player of room.players) {
    if (player.seatIndex === discarderSeatIndex) continue;

    const winPreview = evaluateWinningHand({
      concealedTiles: [...player.hand, discardTile],
      exposedMelds: player.melds,
      flowers: player.flowers,
      seatIndex: getSeatWindIndex(room, player.seatIndex),
      roundWind: room.roundWind,
      isSelfDraw: false,
      rules: room.rules,
    });
    const canWin = winPreview !== null;

    const matchingCount = player.hand.filter((t) => isSameTileKind(t, discardTile)).length;
    const canPong = !player.noPongKong && matchingCount >= 2;
    const canKong = !player.noPongKong && matchingCount >= 3;
    const chowOptions =
      player.seatIndex === nextSeatIndex ? getChowOptions(player.hand, discardTile) : [];

    if (canWin || canPong || canKong || chowOptions.length > 0) {
      eligible.set(player.playerId, { canWin, winPreview, canPong, canKong, chowOptions });
    }
  }

  return eligible;
}

export function setNoPongKong(
  room: EngineRoom,
  playerId: string,
  enabled: boolean
): { ok: boolean } {
  const player = room.players.find((p) => p.playerId === playerId);
  if (!player) return { ok: false };

  player.noPongKong = Boolean(enabled);

  // If enabling No Pong/Kong while a Pong/Kong-only prompt is currently open for this player, pass immediately
  if (player.noPongKong && room.turnPhase === 'claim' && room.pendingClaim) {
    const elig = room.pendingClaim.eligible.get(playerId);
    if (
      elig &&
      !elig.canWin &&
      elig.chowOptions.length === 0 &&
      !room.pendingClaim.responses.has(playerId)
    ) {
      submitClaim(room, playerId, 'pass');
    }
  }

  return { ok: true };
}

const BOT_NAMES = ['Bot Ming', 'Bot Mei', 'Bot Kai', 'Bot Lin'];

export function addBotToRoom(
  room: EngineRoom,
  requesterPlayerId: string
): { ok: boolean; error?: string; bot?: EnginePlayer } {
  if (room.phase !== 'lobby') {
    return { ok: false, error: 'Bots can only be added in the lobby.' };
  }
  if (room.hostPlayerId !== requesterPlayerId) {
    return { ok: false, error: 'Only the host can add bots.' };
  }
  if (room.players.length >= 4) {
    return { ok: false, error: 'Room is already full (4/4).' };
  }

  const usedNames = new Set(room.players.map((p) => p.name));
  const botName = BOT_NAMES.find((n) => !usedNames.has(n)) ?? `Bot ${room.players.length + 1}`;
  const bot: EnginePlayer = {
    playerId: `bot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    socketId: null,
    name: botName,
    isBot: true,
    seatIndex: room.players.length,
    connected: true,
    money: STARTING_MONEY,
    hand: [],
    flowers: [],
    melds: [],
    lastDrawnTileId: null,
    noPongKong: false,
  };
  room.players.push(bot);
  return { ok: true, bot };
}

export function removeBotFromRoom(
  room: EngineRoom,
  requesterPlayerId: string,
  botPlayerId: string
): { ok: boolean; error?: string } {
  if (room.phase !== 'lobby') {
    return { ok: false, error: 'Bots can only be removed in the lobby.' };
  }
  if (room.hostPlayerId !== requesterPlayerId) {
    return { ok: false, error: 'Only the host can remove bots.' };
  }
  const idx = room.players.findIndex((p) => p.playerId === botPlayerId && p.isBot);
  if (idx === -1) {
    return { ok: false, error: 'Bot not found.' };
  }
  room.players.splice(idx, 1);
  room.players.forEach((p, i) => {
    p.seatIndex = i;
  });
  return { ok: true };
}

/**
 * Attempts to reconnect a returning player either by exact `playerId`
 * OR (if the game is already underway or playerId was wiped by Safari)
 * by matching the username (case-insensitive) of a currently OFFLINE seat.
 */
export function findReconnectPlayer(
  room: EngineRoom,
  playerId: string,
  name: string
): { player: EnginePlayer; reclaimedByName: boolean } | null {
  const byId = room.players.find((p) => !p.isBot && p.playerId === playerId);
  if (byId) {
    return { player: byId, reclaimedByName: false };
  }

  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;

  const offlineByName = room.players.find(
    (p) => !p.isBot && !p.connected && p.name.trim().toLowerCase() === normalized
  );
  if (!offlineByName) return null;

  // Migrate playerId references inside the room so pending claims / host stay intact
  const oldId = offlineByName.playerId;
  offlineByName.playerId = playerId;
  if (room.hostPlayerId === oldId) {
    room.hostPlayerId = playerId;
  }
  if (room.pendingClaim) {
    const elig = room.pendingClaim.eligible.get(oldId);
    if (elig) {
      room.pendingClaim.eligible.delete(oldId);
      room.pendingClaim.eligible.set(playerId, elig);
    }
    const resp = room.pendingClaim.responses.get(oldId);
    if (resp) {
      room.pendingClaim.responses.delete(oldId);
      room.pendingClaim.responses.set(playerId, resp);
    }
  }

  return { player: offlineByName, reclaimedByName: true };
}

export function buildRoomSummary(room: EngineRoom): RoomSummary {
  return {
    roomCode: room.roomCode,
    phase: room.phase,
    roundWind: room.roundWind,
    roundNumber: room.roundNumber,
    wallRemaining: room.wall.length,
    players: room.players.map((p) => ({
      name: p.name,
      isBot: p.isBot,
      seatWind: getSeatWind(room, p.seatIndex),
      connected: p.connected,
      money: p.money,
    })),
  };
}

export function startGame(
  room: EngineRoom,
  customWall?: Tile[],
  randomizeSeats = !customWall
): { ok: boolean; error?: string } {
  if (room.players.length < 2) {
    return { ok: false, error: 'Need at least 2 players to start.' };
  }

  // Rotate dealer if starting a new round after a non-dealer won;
  // when starting fresh from the lobby, randomize seat order so the creator isn't always East.
  if (room.phase === 'round_over') {
    room.roundNumber += 1;
    if (room.roundResult?.type === 'win') {
      const winner = room.players.find((p) => p.playerId === room.roundResult?.winnerPlayerId);
      if (winner && winner.seatIndex !== room.dealerSeatIndex) {
        room.dealerSeatIndex = (room.dealerSeatIndex + 1) % room.players.length;
        if (room.dealerSeatIndex === 0) {
          const nextWindIdx = (WIND_SEQUENCE.indexOf(room.roundWind) + 1) % WIND_SEQUENCE.length;
          room.roundWind = WIND_SEQUENCE[nextWindIdx];
        }
      }
    }
  } else {
    room.roundNumber = 1;
    room.roundWind = 'E';
    room.dealerSeatIndex = 0;
    if (randomizeSeats) {
      room.players = shuffle(room.players);
      room.players.forEach((p, idx) => {
        p.seatIndex = idx;
      });
    }
  }

  room.wall = customWall ? [...customWall] : shuffle(createFullDeck());
  room.discards = [];
  room.phase = 'playing';
  room.turnSeatIndex = room.dealerSeatIndex;
  room.turnPhase = 'discard';
  room.lastDrawnFlower = null;
  room.canSelfDrawNow = true;
  room.lastDrawWasReplacement = false;
  room.pendingClaim = null;
  room.roundResult = null;

  for (const player of room.players) {
    player.flowers = [];
    player.melds = [];
    player.lastDrawnTileId = null;
    player.noPongKong = false;
    const count = player.seatIndex === room.dealerSeatIndex ? 14 : 13;
    player.hand = room.wall.splice(0, count);
  }

  for (const player of room.players) {
    replaceFlowersForPlayer(player, room.wall);
  }

  const dealer = room.players.find((p) => p.seatIndex === room.dealerSeatIndex)!;
  room.lastEvent = `Round started (${room.roundWind} Round) — ${dealer.name} (East/Dealer) to discard`;
  return { ok: true };
}

export function drawTile(
  room: EngineRoom,
  playerId: string
): { ok: boolean; error?: string; drawn?: Tile; flowersDrawn?: Tile[] } {
  // Allow the next player in turn order to click Draw Tile directly when no other player
  // has an unresolved claim (acts as an implicit 1-click Pass + Draw for their own Chow/Pong/Win).
  if (room.phase === 'playing' && room.turnPhase === 'claim' && room.pendingClaim) {
    const nextSeat = (room.pendingClaim.discarderSeatIndex + 1) % room.players.length;
    const player = room.players.find((p) => p.playerId === playerId);
    const otherUnresolved = [...room.pendingClaim.eligible.keys()].some(
      (pid) => pid !== playerId && !room.pendingClaim!.responses.has(pid)
    );
    if (player && player.seatIndex === nextSeat && !otherUnresolved) {
      room.pendingClaim = null;
      room.turnSeatIndex = nextSeat;
      room.turnPhase = 'draw';
    }
  }

  if (
    room.phase !== 'playing' ||
    (room.turnPhase !== 'draw' && room.turnPhase !== 'replacement_draw')
  ) {
    return { ok: false, error: 'Not in draw phase.' };
  }
  const player = room.players.find((p) => p.playerId === playerId);
  if (!player || player.seatIndex !== room.turnSeatIndex) {
    return { ok: false, error: 'Not your turn.' };
  }
  if (room.wall.length === 0) {
    room.phase = 'round_over';
    room.lastDrawnFlower = null;
    room.roundResult = { type: 'draw' };
    room.lastEvent = 'Wall exhausted — Draw round (Lau Guk)';
    return { ok: true };
  }

  const isBackWallReplacement = room.turnPhase === 'replacement_draw';
  // Normal draw pulls from the front of the wall; Bou Fa replacement pulls from the back (other side)
  const tile = isBackWallReplacement ? room.wall.pop()! : room.wall.shift()!;

  if (tile.suit === 'flowers') {
    player.flowers.push(tile);
    player.flowers = sortHand(player.flowers);
    room.lastDrawnFlower = tile;

    if (room.wall.length === 0) {
      room.phase = 'round_over';
      room.roundResult = { type: 'draw' };
      room.lastEvent = 'Wall exhausted — Draw round (Lau Guk)';
      return { ok: true, flowersDrawn: [tile] };
    }

    room.turnPhase = 'replacement_draw';
    room.lastEvent = `🌸 ${player.name} drew ${tile.label} — draw replacement from back wall (Bou Fa)`;
    return { ok: true, flowersDrawn: [tile] };
  }

  player.hand.push(tile);
  player.hand = sortHand(player.hand);
  player.lastDrawnTileId = tile.id;
  room.lastDrawnFlower = null;
  room.turnPhase = 'discard';
  room.canSelfDrawNow = true;
  room.lastDrawWasReplacement = isBackWallReplacement;

  if (isBackWallReplacement) {
    room.lastEvent = `${player.name} drew a replacement tile from the back wall (Bou Fa)`;
  }

  return { ok: true, drawn: tile, flowersDrawn: [] };
}

export function declareSelfDrawWin(
  room: EngineRoom,
  playerId: string
): { ok: boolean; error?: string; score?: ScoreResult } {
  if (room.phase !== 'playing' || room.turnPhase !== 'discard' || !room.canSelfDrawNow) {
    return { ok: false, error: 'Cannot declare self-draw win right now.' };
  }
  const player = room.players.find((p) => p.playerId === playerId);
  if (!player || player.seatIndex !== room.turnSeatIndex) {
    return { ok: false, error: 'Not your turn.' };
  }

  const score = getSelfDrawWinPreview(room, player);
  if (!score) {
    return { ok: false, error: 'Hand is not a valid winning hand.' };
  }

  const payouts = applyWinPayouts(room, player.playerId, 'self_draw', score.cappedFaan);

  room.phase = 'round_over';
  room.pendingClaim = null;
  room.canSelfDrawNow = false;
  room.roundResult = {
    type: 'win',
    winnerPlayerId: player.playerId,
    winnerName: player.name,
    winType: 'self_draw',
    winningHand: sortHand(player.hand),
    winningMelds: player.melds,
    winningFlowers: player.flowers,
    score,
    payouts,
  };
  room.lastEvent = `${player.name} won by Self-Draw (${score.cappedFaan} Faan)!`;

  return { ok: true, score };
}

export function discardTile(
  room: EngineRoom,
  playerId: string,
  tileId: string
): { ok: boolean; error?: string; discarded?: Tile } {
  if (room.phase !== 'playing' || room.turnPhase !== 'discard') {
    return { ok: false, error: 'Not in discard phase.' };
  }
  const player = room.players.find((p) => p.playerId === playerId);
  if (!player || player.seatIndex !== room.turnSeatIndex) {
    return { ok: false, error: 'Not your turn.' };
  }

  const idx = player.hand.findIndex((t) => t.id === tileId);
  if (idx === -1) {
    return { ok: false, error: 'Tile not found in hand.' };
  }

  const [discarded] = player.hand.splice(idx, 1);
  player.hand = sortHand(player.hand);
  player.lastDrawnTileId = null;
  room.canSelfDrawNow = false;
  room.lastDrawWasReplacement = false;

  room.discards.push({
    tile: discarded,
    playerId: player.playerId,
    playerName: player.name,
  });

  const eligible = getEligibleClaims(room, player.seatIndex, discarded);
  if (eligible.size > 0) {
    room.turnPhase = 'claim';
    room.pendingClaim = {
      discardTile: discarded,
      discarderSeatIndex: player.seatIndex,
      discarderName: player.name,
      eligible,
      responses: new Map(),
    };
    room.lastEvent = `${player.name} discarded ${discarded.label}`;
  } else if (room.wall.length === 0) {
    room.phase = 'round_over';
    room.roundResult = { type: 'draw' };
    room.pendingClaim = null;
    room.lastEvent = 'Wall exhausted — Draw round (Lau Guk)';
  } else {
    room.turnSeatIndex = (player.seatIndex + 1) % room.players.length;
    room.turnPhase = 'draw';
    room.pendingClaim = null;
    room.lastEvent = `${player.name} discarded ${discarded.label}`;
  }

  return { ok: true, discarded };
}

const CLAIM_PRIORITY: Record<ClaimActionType, number> = {
  pass: 0,
  chow: 1,
  pong: 2,
  kong: 3,
  win: 4,
};

function maxPossiblePriority(elig: EligibleClaim): number {
  if (elig.canWin) return 4;
  if (elig.canKong) return 3;
  if (elig.canPong) return 2;
  if (elig.chowOptions.length > 0) return 1;
  return 0;
}

function seatDistance(fromSeat: number, targetSeat: number, totalPlayers: number): number {
  return (targetSeat - fromSeat + totalPlayers) % totalPlayers;
}

export function submitClaim(
  room: EngineRoom,
  playerId: string,
  action: ClaimActionType,
  chowHandTileIds?: [string, string]
): { ok: boolean; error?: string; resolved?: boolean } {
  if (room.phase !== 'playing' || room.turnPhase !== 'claim' || !room.pendingClaim) {
    return { ok: false, error: 'No active claim window.' };
  }

  const pending = room.pendingClaim;
  const eligibility = pending.eligible.get(playerId);
  if (!eligibility) {
    return { ok: false, error: 'You are not eligible to claim this tile.' };
  }
  if (pending.responses.has(playerId)) {
    return { ok: false, error: 'You already responded to this claim.' };
  }

  if (action === 'win' && !eligibility.canWin) {
    return { ok: false, error: 'Cannot Win on this tile.' };
  }
  if (action === 'pong' && !eligibility.canPong) {
    return { ok: false, error: 'Cannot Pong this tile.' };
  }
  if (action === 'kong' && !eligibility.canKong) {
    return { ok: false, error: 'Cannot Kong this tile.' };
  }
  if (action === 'chow') {
    const valid =
      chowHandTileIds &&
      eligibility.chowOptions.some(
        (opt) =>
          opt.handTileIds[0] === chowHandTileIds[0] &&
          opt.handTileIds[1] === chowHandTileIds[1]
      );
    if (!valid) {
      return { ok: false, error: 'Invalid Chow selection.' };
    }
  }

  pending.responses.set(playerId, { action, chowHandTileIds });

  // Find current best submitted non-pass claim (breaking Win ties by seat order after discarder)
  let bestId: string | null = null;
  let bestChoice: ClaimChoice | null = null;
  let bestDist = Infinity;

  for (const [pid, choice] of pending.responses.entries()) {
    if (choice.action === 'pass') continue;
    const p = room.players.find((pl) => pl.playerId === pid)!;
    const dist = seatDistance(pending.discarderSeatIndex, p.seatIndex, room.players.length);
    const prio = CLAIM_PRIORITY[choice.action];
    const bestPrio = bestChoice ? CLAIM_PRIORITY[bestChoice.action] : 0;

    if (prio > bestPrio || (prio === bestPrio && dist < bestDist)) {
      bestId = pid;
      bestChoice = choice;
      bestDist = dist;
    }
  }

  // Check if any un-responded player could still beat the current best claim
  const allResponded = pending.responses.size === pending.eligible.size;
  if (!allResponded) {
    const currentBestPrio = bestChoice ? CLAIM_PRIORITY[bestChoice.action] : 0;
    for (const [pid, elig] of pending.eligible.entries()) {
      if (pending.responses.has(pid)) continue;
      const maxPrio = maxPossiblePriority(elig);
      const p = room.players.find((pl) => pl.playerId === pid)!;
      const dist = seatDistance(pending.discarderSeatIndex, p.seatIndex, room.players.length);
      if (maxPrio > currentBestPrio || (maxPrio === 4 && currentBestPrio === 4 && dist < bestDist)) {
        return { ok: true, resolved: false };
      }
    }
  }

  if (!bestId || !bestChoice) {
    room.pendingClaim = null;
    if (room.wall.length === 0) {
      room.phase = 'round_over';
      room.roundResult = { type: 'draw' };
      room.lastEvent = 'Wall exhausted — Draw round (Lau Guk)';
    } else {
      room.turnSeatIndex = (pending.discarderSeatIndex + 1) % room.players.length;
      room.turnPhase = 'draw';
    }
    return { ok: true, resolved: true };
  }

  const claimer = room.players.find((p) => p.playerId === bestId)!;
  const claimedEntry = room.discards.pop()!;
  const claimedTile = claimedEntry.tile;

  // Handle Discard Win
  if (bestChoice.action === 'win') {
    const winningHand = sortHand([...claimer.hand, claimedTile]);
    const score = pending.eligible.get(bestId)!.winPreview!;
    claimer.hand = winningHand;
    const payouts = applyWinPayouts(
      room,
      claimer.playerId,
      'discard',
      score.cappedFaan,
      pending.discarderSeatIndex
    );

    room.phase = 'round_over';
    room.pendingClaim = null;
    room.canSelfDrawNow = false;
    room.roundResult = {
      type: 'win',
      winnerPlayerId: claimer.playerId,
      winnerName: claimer.name,
      winType: 'discard',
      discarderName: pending.discarderName,
      winningTile: claimedTile,
      winningHand,
      winningMelds: claimer.melds,
      winningFlowers: claimer.flowers,
      score,
      payouts,
    };
    room.lastEvent = `${claimer.name} won off ${pending.discarderName}'s ${claimedTile.label} (${score.cappedFaan} Faan)!`;
    return { ok: true, resolved: true };
  }

  // Handle Chow / Pong / Open Kong
  const takenFromHand: Tile[] = [];
  if (bestChoice.action === 'pong' || bestChoice.action === 'kong') {
    const needed = bestChoice.action === 'kong' ? 3 : 2;
    for (let i = 0; i < needed; i++) {
      const idx = claimer.hand.findIndex((t) => isSameTileKind(t, claimedTile));
      takenFromHand.push(claimer.hand.splice(idx, 1)[0]);
    }
  } else if (bestChoice.action === 'chow' && bestChoice.chowHandTileIds) {
    for (const id of bestChoice.chowHandTileIds) {
      const idx = claimer.hand.findIndex((t) => t.id === id);
      takenFromHand.push(claimer.hand.splice(idx, 1)[0]);
    }
  }

  const meld: Meld = {
    type: bestChoice.action as 'chow' | 'pong' | 'kong',
    tiles: sortHand([...takenFromHand, claimedTile]),
    fromSeatIndex: pending.discarderSeatIndex,
  };
  claimer.melds.push(meld);

  if (bestChoice.action === 'kong') {
    const { drawn } = drawReplacementFromBack(claimer, room.wall);
    claimer.lastDrawnTileId = drawn?.id ?? null;
    room.canSelfDrawNow = true;
    room.lastDrawWasReplacement = true;
  } else {
    claimer.hand = sortHand(claimer.hand);
    claimer.lastDrawnTileId = null;
    room.canSelfDrawNow = false;
    room.lastDrawWasReplacement = false;
  }

  room.turnSeatIndex = claimer.seatIndex;
  room.turnPhase = 'discard';
  room.pendingClaim = null;
  const actionLabel =
    bestChoice.action === 'kong' ? 'Kong' : bestChoice.action === 'pong' ? 'Pong' : 'Chow';
  room.lastEvent = `${claimer.name} claimed ${actionLabel} on ${claimedTile.label}`;

  return { ok: true, resolved: true };
}

/**
 * Builds a filtered view of the room for one specific player.
 * Each player only receives their own hidden hand, claim options, and self-draw win preview.
 */
export function buildViewForPlayer(room: EngineRoom, playerId: string): RoomStateView {
  const me = room.players.find((p) => p.playerId === playerId);

  let myClaimOptions: ClaimOptionsForPlayer | null = null;
  if (room.phase === 'playing' && room.turnPhase === 'claim' && room.pendingClaim) {
    const elig = room.pendingClaim.eligible.get(playerId);
    if (elig) {
      myClaimOptions = {
        discardTile: room.pendingClaim.discardTile,
        fromPlayerName: room.pendingClaim.discarderName,
        canWin: elig.canWin,
        winPreview: elig.winPreview,
        canPong: elig.canPong,
        canKong: elig.canKong,
        chowOptions: elig.chowOptions,
        hasResponded: room.pendingClaim.responses.has(playerId),
      };
    }
  }

  const selfDrawWinPreview = me ? getSelfDrawWinPreview(room, me) : null;
  const selfKongOptions = me ? getSelfKongOptions(room, me) : [];

  let canDrawNow = false;
  if (room.phase === 'playing' && me) {
    if (room.turnPhase === 'draw' && room.turnSeatIndex === me.seatIndex) {
      canDrawNow = true;
    } else if (room.turnPhase === 'claim' && room.pendingClaim) {
      const nextSeat = (room.pendingClaim.discarderSeatIndex + 1) % room.players.length;
      const otherUnresolved = [...room.pendingClaim.eligible.keys()].some(
        (pid) => pid !== playerId && !room.pendingClaim!.responses.has(pid)
      );
      if (me.seatIndex === nextSeat && !otherUnresolved) {
        canDrawNow = true;
      }
    }
  }

  return {
    roomCode: room.roomCode,
    phase: room.phase,
    hostPlayerId: room.hostPlayerId,
    rules: room.rules,
    roundWind: room.roundWind,
    roundNumber: room.roundNumber,
    dealerSeatIndex: room.dealerSeatIndex,
    players: room.players.map((p) => ({
      playerId: p.playerId,
      name: p.name,
      isBot: p.isBot,
      seatIndex: p.seatIndex,
      seatWind: getSeatWind(room, p.seatIndex),
      connected: p.connected,
      money: p.money,
      visibleFaan: calculateVisibleFaan({
        exposedMelds: p.melds,
        flowers: p.flowers,
        seatWindIndex: getSeatWindIndex(room, p.seatIndex),
        roundWind: room.roundWind,
        maxFaan: room.rules.maxFaan,
      }),
      handCount: p.hand.length,
      flowers: p.flowers,
      melds: p.melds,
    })),
    myPlayerId: playerId,
    myHand: me ? me.hand : [],
    myLastDrawnTileId: me ? me.lastDrawnTileId : null,
    myNoPongKong: me ? me.noPongKong : false,
    canDrawNow,
    turnSeatIndex: room.turnSeatIndex,
    turnPhase: room.turnPhase,
    lastDrawnFlower: room.lastDrawnFlower,
    wallRemaining: room.wall.length,
    discards: room.discards,
    myClaimOptions,
    selfDrawWinPreview,
    selfKongOptions,
    roundResult: room.roundResult,
    lastEvent: room.lastEvent,
  };
}
