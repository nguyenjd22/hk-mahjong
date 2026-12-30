import { describe, it, expect } from 'vitest';
import type { Suit, Tile } from '@hk-mahjong/shared';
import {
  buildViewForPlayer,
  callWait,
  createDefaultRules,
  declareSelfDrawWin,
  declareSelfKong,
  discardTile,
  drawTile,
  expireDiscardBuffer,
  getChowOptions,
  setAutoPass,
  sortHand,
  startGame,
  STARTING_MONEY,
  submitClaim,
  updateRules,
  type EngineRoom,
} from './engine.js';

function makeTile(suit: Suit, value: string, copy = 0): Tile {
  return {
    id: `${suit}-${value}-${copy}`,
    suit,
    value,
    label: `${value} ${suit}`,
    symbol: '🀫',
  };
}

function makeRoom(playerCount = 4): EngineRoom {
  const players = Array.from({ length: playerCount }, (_, i) => ({
    playerId: `p${i}`,
    socketId: `sock-${i}`,
    name: `Player ${i}`,
    seatIndex: i,
    connected: true,
    money: STARTING_MONEY,
    hand: [],
    flowers: [],
    melds: [],
    lastDrawnTileId: null,
    autoPass: false,
  }));

  return {
    roomCode: 'TEST',
    phase: 'lobby',
    hostPlayerId: 'p0',
    rules: createDefaultRules(),
    roundWind: 'E',
    roundNumber: 1,
    dealerSeatIndex: 0,
    players,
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
}

describe('sortHand', () => {
  it('sorts suits and values in canonical HK Mahjong order (including West vs White Dragon)', () => {
    const unsorted: Tile[] = [
      makeTile('flowers', 'S1'),
      makeTile('dragons', 'W'), // White Dragon
      makeTile('characters', '9'),
      makeTile('winds', 'W'),   // West Wind
      makeTile('dots', '3'),
      makeTile('bamboo', '1'),
      makeTile('winds', 'E'),
      makeTile('dragons', 'R'),
      makeTile('dots', '1'),
      makeTile('flowers', 'F1'),
    ];

    const sorted = sortHand(unsorted);
    expect(sorted.map((t) => `${t.suit}:${t.value}`)).toEqual([
      'dots:1',
      'dots:3',
      'bamboo:1',
      'characters:9',
      'winds:E',
      'winds:W',
      'dragons:R',
      'dragons:W',
      'flowers:F1',
      'flowers:S1',
    ]);
  });
});

describe('Flower replacement rules', () => {
  it('automatically replaces flowers dealt in initial hands from the back of the wall (including chained flowers)', () => {
    const room = makeRoom(2);

    // Build a deterministic wall:
    // Front 14 tiles -> Seat 0 (includes 1 flower: F1)
    // Next 13 tiles  -> Seat 1 (no flowers)
    // Middle tiles   -> filler
    // Back of wall   -> [..., non-flower replacement (9 Bamboo), chained flower (S2)]
    // (wall.pop() pulls S2 first, then 9 Bamboo!)
    const seat0Tiles = [
      makeTile('flowers', 'F1'),
      ...Array.from({ length: 13 }, (_, i) => makeTile('dots', String((i % 9) + 1), Math.floor(i / 9))),
    ];
    const seat1Tiles = Array.from({ length: 13 }, (_, i) =>
      makeTile('characters', String((i % 9) + 1), Math.floor(i / 9))
    );
    const backReplacement = makeTile('bamboo', '9', 0);
    const chainedFlower = makeTile('flowers', 'S2', 0);

    const wall = [...seat0Tiles, ...seat1Tiles, makeTile('winds', 'E', 0), backReplacement, chainedFlower];

    const res = startGame(room, wall);
    expect(res.ok).toBe(true);

    // Seat 0 should have 14 non-flower tiles and 2 flowers (F1 + chained S2)
    expect(room.players[0].hand).toHaveLength(14);
    expect(room.players[0].hand.some((t) => t.suit === 'flowers')).toBe(false);
    expect(room.players[0].flowers.map((t) => t.value)).toEqual(['F1', 'S2']);
    expect(room.players[0].hand.some((t) => t.id === backReplacement.id)).toBe(true);

    // Seat 1 should have 13 tiles and 0 flowers
    expect(room.players[1].hand).toHaveLength(13);
    expect(room.players[1].flowers).toHaveLength(0);
  });

  it('prompts for back-of-wall replacement (Bou Fa) when drawing a flower during drawTile', () => {
    const room = makeRoom(2);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'draw';
    room.players[0].hand = [makeTile('dots', '1', 0)];

    const drawnFlower = makeTile('flowers', 'F3', 0);
    const middleTile = makeTile('winds', 'N', 0);
    const backTile = makeTile('bamboo', '7', 0);
    // Front = drawnFlower, Back = backTile
    room.wall = [drawnFlower, middleTile, backTile];

    // Step 1: Normal draw hits Flower F3 -> enters replacement_draw phase
    const res1 = drawTile(room, 'p0');
    expect(res1.ok).toBe(true);
    expect(res1.flowersDrawn?.map((f) => f.value)).toEqual(['F3']);
    expect(room.turnPhase).toBe('replacement_draw');
    expect(room.lastDrawnFlower?.id).toBe(drawnFlower.id);
    expect(room.players[0].flowers.map((f) => f.value)).toEqual(['F3']);

    // Step 2: Click "Draw from Back Wall (Bou Fa)" -> pulls backTile from back of wall
    const res2 = drawTile(room, 'p0');
    expect(res2.ok).toBe(true);
    expect(res2.drawn?.id).toBe(backTile.id);
    expect(room.players[0].hand.map((t) => t.id)).toContain(backTile.id);
    expect(room.turnPhase).toBe('discard');
    expect(room.lastDrawnFlower).toBeNull();
    expect(room.lastDrawWasReplacement).toBe(true);
  });
});

describe('getChowOptions', () => {
  it('finds multiple Chow combinations when holding overlapping tiles', () => {
    const hand = [
      makeTile('dots', '3', 0),
      makeTile('dots', '4', 0),
      makeTile('dots', '6', 0),
      makeTile('dots', '7', 0),
    ];
    const discard = makeTile('dots', '5', 1);

    const options = getChowOptions(hand, discard);
    expect(options.map((o) => o.label)).toEqual(['3-4-5 Dots', '4-5-6 Dots', '5-6-7 Dots']);
  });

  it('returns no Chow options for honor or flower tiles', () => {
    const hand = [makeTile('winds', 'E', 0), makeTile('winds', 'S', 0), makeTile('winds', 'W', 0)];
    expect(getChowOptions(hand, makeTile('winds', 'N', 0))).toEqual([]);
  });
});

describe('Claim window & priority (Chow / Pong / Kong)', () => {
  it('skips claim phase and advances turn immediately when nobody can claim', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.wall = [makeTile('dots', '5', 3)];
    const discard = makeTile('winds', 'E', 0);
    room.players[0].hand = [discard, makeTile('dots', '1', 0)];
    room.players[1].hand = [makeTile('bamboo', '2', 0)];
    room.players[2].hand = [makeTile('characters', '9', 0)];

    const res = discardTile(room, 'p0', discard.id);
    expect(res.ok).toBe(true);
    expect(room.turnPhase).toBe('draw');
    expect(room.turnSeatIndex).toBe(1);
    expect(room.pendingClaim).toBeNull();
  });

  it('only allows the next player to Chow, while any player can Pong', () => {
    const room = makeRoom(4);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';

    const fiveBamboo = makeTile('bamboo', '5', 0);
    room.players[0].hand = [fiveBamboo, makeTile('dots', '1', 0)];
    // Seat 1 (next player) can Chow 4-5-6
    room.players[1].hand = [makeTile('bamboo', '4', 0), makeTile('bamboo', '6', 0)];
    // Seat 2 (NOT next player) also holds 4 & 6 Bamboo — should NOT be allowed to Chow!
    room.players[2].hand = [makeTile('bamboo', '4', 1), makeTile('bamboo', '6', 1)];
    // Seat 3 holds two 5 Bamboos — CAN Pong!
    room.players[3].hand = [makeTile('bamboo', '5', 1), makeTile('bamboo', '5', 2)];

    discardTile(room, 'p0', fiveBamboo.id);

    expect(room.turnPhase).toBe('claim');
    expect(buildViewForPlayer(room, 'p1').myClaimOptions?.chowOptions).toHaveLength(1);
    expect(buildViewForPlayer(room, 'p2').myClaimOptions).toBeNull(); // Cannot Chow out of turn
    expect(buildViewForPlayer(room, 'p3').myClaimOptions?.canPong).toBe(true);
  });

  it('resolves Pong over Chow even when Chow is submitted first', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';

    const fiveBamboo = makeTile('bamboo', '5', 0);
    const fourBamboo = makeTile('bamboo', '4', 0);
    const sixBamboo = makeTile('bamboo', '6', 0);

    room.players[0].hand = [fiveBamboo, makeTile('dots', '1', 0)];
    room.players[1].hand = [fourBamboo, sixBamboo, makeTile('dots', '2', 0)];
    room.players[2].hand = [
      makeTile('bamboo', '5', 1),
      makeTile('bamboo', '5', 2),
      makeTile('dots', '3', 0),
    ];

    discardTile(room, 'p0', fiveBamboo.id);
    expect(room.turnPhase).toBe('claim');

    // Seat 1 submits Chow first — must wait for Seat 2 (who has higher-priority Pong)
    const chowRes = submitClaim(room, 'p1', 'chow', [fourBamboo.id, sixBamboo.id]);
    expect(chowRes.ok).toBe(true);
    expect(chowRes.resolved).toBe(false);
    expect(room.turnPhase).toBe('claim');

    // Seat 2 submits Pong — beats Chow and resolves immediately
    const pongRes = submitClaim(room, 'p2', 'pong');
    expect(pongRes.ok).toBe(true);
    expect(pongRes.resolved).toBe(true);

    expect(room.turnPhase).toBe('discard');
    expect(room.turnSeatIndex).toBe(2);
    expect(room.discards).toHaveLength(0); // Claimed tile removed from discard pond
    expect(room.players[2].melds).toHaveLength(1);
    expect(room.players[2].melds[0].type).toBe('pong');
    expect(room.players[2].melds[0].tiles).toHaveLength(3);
    expect(room.players[2].hand).toHaveLength(1);
  });

  it('advances turn to next player when all eligible players pass', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.wall = [makeTile('bamboo', '9', 3)];

    const fiveDots = makeTile('dots', '5', 0);
    room.players[0].hand = [fiveDots, makeTile('winds', 'E', 0)];
    room.players[1].hand = [makeTile('dots', '4', 0), makeTile('dots', '6', 0)];
    room.players[2].hand = [makeTile('dots', '5', 1), makeTile('dots', '5', 2)];

    discardTile(room, 'p0', fiveDots.id);
    submitClaim(room, 'p1', 'pass');
    const finalRes = submitClaim(room, 'p2', 'pass');

    expect(finalRes.resolved).toBe(true);
    expect(room.turnPhase).toBe('draw');
    expect(room.turnSeatIndex).toBe(1);
    expect(room.discards).toHaveLength(1); // Tile remains in discard pond
  });

  it('handles Open Kong by forming a 4-tile meld and drawing a back-of-wall replacement (with flower check)', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';

    const red0 = makeTile('dragons', 'R', 0);
    room.players[0].hand = [red0, makeTile('dots', '1', 0)];
    room.players[1].hand = [makeTile('dots', '2', 0)];
    room.players[2].hand = [
      makeTile('dragons', 'R', 1),
      makeTile('dragons', 'R', 2),
      makeTile('dragons', 'R', 3),
      makeTile('dots', '9', 0),
    ];

    const replacementTile = makeTile('bamboo', '8', 0);
    const backFlower = makeTile('flowers', 'F2', 0);
    room.wall = [makeTile('winds', 'S', 0), replacementTile, backFlower];

    discardTile(room, 'p0', red0.id);
    expect(room.turnPhase).toBe('claim');

    const kongRes = submitClaim(room, 'p2', 'kong');
    expect(kongRes.ok).toBe(true);
    expect(kongRes.resolved).toBe(true);

    expect(room.turnSeatIndex).toBe(2);
    expect(room.turnPhase).toBe('discard');
    expect(room.players[2].melds).toHaveLength(1);
    expect(room.players[2].melds[0].type).toBe('kong');
    expect(room.players[2].melds[0].tiles).toHaveLength(4);
    expect(room.players[2].flowers.map((f) => f.value)).toEqual(['F2']);
    expect(room.players[2].hand.map((t) => t.id)).toContain(replacementTile.id);
  });

  it('allows host to update lobby house rules and rejects non-host updates', () => {
    const room = makeRoom(2);
    expect(updateRules(room, 'p1', { minFaan: 0 }).ok).toBe(false);
    expect(updateRules(room, 'p0', { minFaan: 0, maxFaan: 10, allowSevenPairs: false }).ok).toBe(true);
    expect(room.rules).toEqual({
      minFaan: 0,
      maxFaan: 10,
      discardBufferSeconds: 3,
      allowSevenPairs: false,
      allowThirteenOrphans: true,
    });
  });

  it('resolves Discard Win over Pong even if Pong is submitted first', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.rules.minFaan = 0;

    const winningDiscard = makeTile('dots', '9', 0);
    room.players[0].hand = [winningDiscard, makeTile('winds', 'E', 0)];

    // Seat 1 can Pong 9 Dots
    room.players[1].hand = [makeTile('dots', '9', 1), makeTile('dots', '9', 2)];

    // Seat 2 is 1 tile away from Seven Pairs (needs 9 Dots)
    room.players[2].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '1', 1),
      makeTile('dots', '3', 0), makeTile('dots', '3', 1),
      makeTile('bamboo', '2', 0), makeTile('bamboo', '2', 1),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '4', 1),
      makeTile('characters', '5', 0), makeTile('characters', '5', 1),
      makeTile('winds', 'N', 0), makeTile('winds', 'N', 1),
      makeTile('dots', '9', 3),
    ];

    discardTile(room, 'p0', winningDiscard.id);
    expect(room.turnPhase).toBe('claim');
    expect(buildViewForPlayer(room, 'p2').myClaimOptions?.canWin).toBe(true);

    // Seat 1 submits Pong first -> must wait for Seat 2 (who can Win!)
    const pongRes = submitClaim(room, 'p1', 'pong');
    expect(pongRes.ok).toBe(true);
    expect(pongRes.resolved).toBe(false);

    // Seat 2 declares Win -> beats Pong and ends the round
    const winRes = submitClaim(room, 'p2', 'win');
    expect(winRes.ok).toBe(true);
    expect(winRes.resolved).toBe(true);
    expect(room.phase).toBe('round_over');
    expect(room.roundResult?.type).toBe('win');
    expect(room.roundResult?.winnerPlayerId).toBe('p2');
    expect(room.roundResult?.winType).toBe('discard');
  });

  it('supports Self-Draw Win right after drawing the winning tile', () => {
    const room = makeRoom(2);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'draw';

    // Seat 0 holds 13 tiles waiting on 9 Dots for Seven Pairs (4 Faan >= 3 minFaan)
    room.players[0].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '1', 1),
      makeTile('dots', '3', 0), makeTile('dots', '3', 1),
      makeTile('bamboo', '2', 0), makeTile('bamboo', '2', 1),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '4', 1),
      makeTile('characters', '5', 0), makeTile('characters', '5', 1),
      makeTile('winds', 'N', 0), makeTile('winds', 'N', 1),
      makeTile('dots', '9', 0),
    ];
    room.wall = [makeTile('dots', '9', 1), makeTile('winds', 'S', 0)];

    drawTile(room, 'p0');
    const view = buildViewForPlayer(room, 'p0');
    expect(view.selfDrawWinPreview).not.toBeNull();
    expect(view.selfDrawWinPreview!.cappedFaan).toBeGreaterThanOrEqual(4);

    const winRes = declareSelfDrawWin(room, 'p0');
    expect(winRes.ok).toBe(true);
    expect(room.phase).toBe('round_over');
    expect(room.roundResult?.winType).toBe('self_draw');
  });

  it('ends the round in a Draw (Lau Guk) when the wall runs out', () => {
    const room = makeRoom(2);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.wall = []; // Empty wall
    const discard = makeTile('winds', 'E', 0);
    room.players[0].hand = [discard, makeTile('dots', '1', 0)];
    room.players[1].hand = [makeTile('bamboo', '2', 0)];

    discardTile(room, 'p0', discard.id);
    expect(room.phase).toBe('round_over');
    expect(room.roundResult?.type).toBe('draw');
  });

  it('keeps dealer when dealer wins, rotates dealer when non-dealer wins, and advances roundWind after full cycle', () => {
    const room = makeRoom(2);
    startGame(room);
    expect(room.dealerSeatIndex).toBe(0);
    expect(room.roundWind).toBe('E');
    expect(buildViewForPlayer(room, 'p0').players.map((p) => p.seatWind)).toEqual(['E', 'S']);

    // Case 1: Dealer (p0) wins -> dealer stays seat 0
    room.phase = 'round_over';
    room.roundResult = { type: 'win', winnerPlayerId: 'p0', winnerName: 'Player 0' };
    startGame(room);
    expect(room.dealerSeatIndex).toBe(0);
    expect(room.roundWind).toBe('E');
    expect(room.players[0].hand).toHaveLength(14);
    expect(room.players[1].hand).toHaveLength(13);

    // Case 2: Non-dealer (p1) wins -> dealer rotates to seat 1 (p1 becomes East, p0 becomes South)
    room.phase = 'round_over';
    room.roundResult = { type: 'win', winnerPlayerId: 'p1', winnerName: 'Player 1' };
    startGame(room);
    expect(room.dealerSeatIndex).toBe(1);
    expect(room.turnSeatIndex).toBe(1);
    expect(room.roundWind).toBe('E');
    expect(room.players[1].hand).toHaveLength(14);
    expect(room.players[0].hand).toHaveLength(13);
    expect(buildViewForPlayer(room, 'p0').players.map((p) => p.seatWind)).toEqual(['S', 'E']);

    // Case 3: Non-dealer (p0) wins while seat 1 is dealer -> wraps back to seat 0 AND advances roundWind to 'S'
    room.phase = 'round_over';
    room.roundResult = { type: 'win', winnerPlayerId: 'p0', winnerName: 'Player 0' };
    startGame(room);
    expect(room.dealerSeatIndex).toBe(0);
    expect(room.roundWind).toBe('S');
    expect(buildViewForPlayer(room, 'p0').players.map((p) => p.seatWind)).toEqual(['E', 'S']);
  });

  it('strictly enforces Sik (Win) > Pong > Chow when all three compete on the same discard', () => {
    const setupThreeWayContest = () => {
      const room = makeRoom(4);
      room.phase = 'playing';
      room.turnSeatIndex = 0;
      room.turnPhase = 'discard';
      room.wall = [makeTile('winds', 'W', 0)];

      const fiveBamboo = makeTile('bamboo', '5', 0);
      const fourBamboo = makeTile('bamboo', '4', 0);
      const sixBamboo = makeTile('bamboo', '6', 0);

      // Seat 0 discards 5 Bamboo
      room.players[0].hand = [fiveBamboo, makeTile('dots', '1', 0)];
      // Seat 1 (next player) can Chow 4-5-6 Bamboo
      room.players[1].hand = [fourBamboo, sixBamboo, makeTile('dots', '2', 0)];
      // Seat 2 can Pong 5 Bamboo
      room.players[2].hand = [
        makeTile('bamboo', '5', 1),
        makeTile('bamboo', '5', 2),
        makeTile('dots', '3', 0),
      ];
      // Seat 3 can Sik (Win) on 5 Bamboo (Seven Pairs = 4 Faan >= 1 minFaan)
      room.players[3].hand = [
        makeTile('dots', '1', 1), makeTile('dots', '1', 2),
        makeTile('dots', '3', 1), makeTile('dots', '3', 2),
        makeTile('bamboo', '2', 0), makeTile('bamboo', '2', 1),
        makeTile('bamboo', '8', 0), makeTile('bamboo', '8', 1),
        makeTile('characters', '4', 0), makeTile('characters', '4', 1),
        makeTile('winds', 'N', 0), makeTile('winds', 'N', 1),
        makeTile('bamboo', '5', 3),
      ];

      discardTile(room, 'p0', fiveBamboo.id);
      return { room, fourBamboo, sixBamboo };
    };

    // 1) All three claim in reverse priority order (Chow -> Pong -> Win): Win MUST beat Pong and Chow
    {
      const { room, fourBamboo, sixBamboo } = setupThreeWayContest();
      expect(submitClaim(room, 'p1', 'chow', [fourBamboo.id, sixBamboo.id]).resolved).toBe(false);
      expect(submitClaim(room, 'p2', 'pong').resolved).toBe(false); // Must still wait for Seat 3's Win!
      const winRes = submitClaim(room, 'p3', 'win');
      expect(winRes.resolved).toBe(true);
      expect(room.phase).toBe('round_over');
      expect(room.roundResult?.winnerPlayerId).toBe('p3');
    }

    // 2) Win passes, Pong and Chow both claim: Pong MUST beat Chow
    {
      const { room, fourBamboo, sixBamboo } = setupThreeWayContest();
      expect(submitClaim(room, 'p1', 'chow', [fourBamboo.id, sixBamboo.id]).resolved).toBe(false);
      expect(submitClaim(room, 'p2', 'pong').resolved).toBe(false);
      const passRes = submitClaim(room, 'p3', 'pass');
      expect(passRes.resolved).toBe(true);
      expect(room.phase).toBe('playing');
      expect(room.turnSeatIndex).toBe(2);
      expect(room.players[2].melds[0].type).toBe('pong');
    }

    // 3) Both Win and Pong pass: Chow succeeds
    {
      const { room, fourBamboo, sixBamboo } = setupThreeWayContest();
      expect(submitClaim(room, 'p1', 'chow', [fourBamboo.id, sixBamboo.id]).resolved).toBe(false);
      expect(submitClaim(room, 'p2', 'pass').resolved).toBe(false);
      const passRes = submitClaim(room, 'p3', 'pass');
      expect(passRes.resolved).toBe(true);
      expect(room.phase).toBe('playing');
      expect(room.turnSeatIndex).toBe(1);
      expect(room.players[1].melds[0].type).toBe('chow');
    }
  });

  it('tracks lastDrawnTileId on draw and clears it on discard', () => {
    const room = makeRoom(2);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'draw';
    const existing = makeTile('dots', '1', 0);
    const drawn = makeTile('bamboo', '5', 0);
    room.players[0].hand = [existing];
    room.wall = [drawn, makeTile('winds', 'N', 0)];

    drawTile(room, 'p0');
    expect(buildViewForPlayer(room, 'p0').myLastDrawnTileId).toBe(drawn.id);
    expect(buildViewForPlayer(room, 'p1').myLastDrawnTileId).toBeNull();

    discardTile(room, 'p0', existing.id);
    expect(buildViewForPlayer(room, 'p0').myLastDrawnTileId).toBeNull();
  });

  it('settles $400 bankroll payouts accurately for Discard Win and Self-Draw Win', () => {
    // 1) Discard Win: 4 players, 4 Faan (Seven Pairs, non-seat flower so exactly 4 Faan)
    // Discarder pays $32, other 2 players pay $16 each -> Winner gets +$64 ($464)
    const room1 = makeRoom(4);
    room1.phase = 'playing';
    room1.turnSeatIndex = 0;
    room1.turnPhase = 'discard';
    room1.wall = [makeTile('winds', 'W', 0)];

    const winTile = makeTile('dots', '9', 0);
    room1.players[0].hand = [winTile, makeTile('winds', 'E', 0)];
    room1.players[1].hand = [makeTile('bamboo', '1', 0)];
    room1.players[2].hand = [makeTile('bamboo', '2', 0)];
    room1.players[3].flowers = [makeTile('flowers', 'F1')]; // non-seat flower for seat 3
    room1.players[3].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '1', 1),
      makeTile('dots', '3', 0), makeTile('dots', '3', 1),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '4', 1),
      makeTile('bamboo', '6', 0), makeTile('bamboo', '6', 1),
      makeTile('characters', '2', 0), makeTile('characters', '2', 1),
      makeTile('winds', 'N', 0), makeTile('winds', 'N', 1),
      makeTile('dots', '9', 1),
    ];

    discardTile(room1, 'p0', winTile.id);
    submitClaim(room1, 'p3', 'win');

    expect(room1.roundResult?.score?.cappedFaan).toBe(4);
    expect(room1.players[0].money).toBe(400 - 32); // Discarder paid $32
    expect(room1.players[1].money).toBe(400 - 16); // Other paid $16
    expect(room1.players[2].money).toBe(400 - 16); // Other paid $16
    expect(room1.players[3].money).toBe(400 + 64); // Winner won $64

    // 2) Self-Draw Win: 4 players, 3 Faan (Half Flush + non-seat flower + Self-Draw? Let's make exact 3 Faan:
    //    Exposed Pong of 2 Dots + all Dots + East Wind pair? No: Exposed Pong of 2 Dots + 3 Chows of mixed suits?
    //    Simplest exact 3 Faan Self-Draw: Exposed Red Dragon Pong (+1) + Exposed Green Dragon Pong (+1) + Self-Draw (+1) = 3 Faan!)
    const room2 = makeRoom(4);
    room2.phase = 'playing';
    room2.turnSeatIndex = 0;
    room2.turnPhase = 'draw';
    room2.players[0].flowers = [makeTile('flowers', 'F2')]; // non-seat flower for seat 0
    room2.players[0].melds = [
      { type: 'pong', tiles: [makeTile('dragons', 'R', 0), makeTile('dragons', 'R', 1), makeTile('dragons', 'R', 2)], fromSeatIndex: 1 },
      { type: 'pong', tiles: [makeTile('dragons', 'G', 0), makeTile('dragons', 'G', 1), makeTile('dragons', 'G', 2)], fromSeatIndex: 2 },
    ];
    room2.players[0].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '2', 0), makeTile('dots', '3', 0),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '5', 0), makeTile('bamboo', '6', 0),
      makeTile('characters', '9', 0),
    ];
    room2.wall = [makeTile('characters', '9', 1), makeTile('winds', 'S', 0)];

    drawTile(room2, 'p0');
    declareSelfDrawWin(room2, 'p0');

    expect(room2.roundResult?.score?.cappedFaan).toBe(3);
    // 3 Faan Self-Draw: every other player pays $16 (double of $8), winner receives +$48
    expect(room2.players[0].money).toBe(400 + 48);
    expect(room2.players[1].money).toBe(400 - 16);
    expect(room2.players[2].money).toBe(400 - 16);
    expect(room2.players[3].money).toBe(400 - 16);
  });

  it('awards +1 bonus Faan for winning on a Flower replacement tile drawn from the back of the wall', () => {
    const room = makeRoom(2);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'draw';

    // Seat 0 holds 13 tiles waiting on 9 Characters (with 2 exposed Dragon pongs = 2 base faan)
    room.players[0].melds = [
      { type: 'pong', tiles: [makeTile('dragons', 'R', 0), makeTile('dragons', 'R', 1), makeTile('dragons', 'R', 2)], fromSeatIndex: 1 },
      { type: 'pong', tiles: [makeTile('dragons', 'G', 0), makeTile('dragons', 'G', 1), makeTile('dragons', 'G', 2)], fromSeatIndex: 1 },
    ];
    room.players[0].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '2', 0), makeTile('dots', '3', 0),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '5', 0), makeTile('bamboo', '6', 0),
      makeTile('characters', '9', 0),
    ];

    // Front of wall = Flower F2 (non-seat flower for seat 0 -> 0 flower faan),
    // Back of wall = 9 Characters (the winning replacement tile!)
    room.wall = [makeTile('flowers', 'F2', 0), makeTile('winds', 'N', 0), makeTile('characters', '9', 1)];

    drawTile(room, 'p0'); // Draws Flower F2 -> enters replacement_draw
    expect(room.turnPhase).toBe('replacement_draw');
    drawTile(room, 'p0'); // Draws 9 Characters from back of wall (Bou Fa)
    const preview = buildViewForPlayer(room, 'p0').selfDrawWinPreview;
    expect(preview).not.toBeNull();
    // 2 Dragon pongs (+2) + Self-Draw (+1) + Flower / Kong Replacement Win (+1) = 4 Faan
    expect(preview!.totalFaan).toBe(4);
    expect(preview!.breakdown.some((b) => b.name.includes('Flower / Kong Replacement Win'))).toBe(true);
  });

  it('supports Concealed Kong, Promoted Kong, and chained Kongs after a Kong replacement draw', () => {
    const room = makeRoom(3);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';

    // Seat 0 discards Red Dragon -> Seat 2 claims Open Kong
    const red0 = makeTile('dragons', 'R', 0);
    room.players[0].hand = [red0, makeTile('dots', '1', 0)];
    room.players[1].hand = [makeTile('dots', '2', 0)];

    // Seat 2 holds 3 Red Dragons (for Open Kong), an exposed Pong of 3 Bamboo,
    // and 3 copies of 7 Dots (waiting on the 4th 7 Dots for a Concealed Kong!)
    room.players[2].melds = [
      {
        type: 'pong',
        tiles: [makeTile('bamboo', '3', 0), makeTile('bamboo', '3', 1), makeTile('bamboo', '3', 2)],
        fromSeatIndex: 1,
      },
    ];
    room.players[2].hand = [
      makeTile('dragons', 'R', 1),
      makeTile('dragons', 'R', 2),
      makeTile('dragons', 'R', 3),
      makeTile('dots', '7', 0),
      makeTile('dots', '7', 1),
      makeTile('dots', '7', 2),
      makeTile('winds', 'N', 0),
    ];

    // Back of wall (popped in reverse order):
    // 1st pop (Open Kong replacement)      -> 7 Dots (completes 4x 7 Dots Concealed Kong!)
    // 2nd pop (Concealed Kong replacement) -> 3 Bamboo (completes Promoted Kong on exposed 3 Bamboo Pong!)
    // 3rd pop (Promoted Kong replacement)  -> 9 Characters
    const rep3 = makeTile('characters', '9', 0);
    const rep2 = makeTile('bamboo', '3', 3);
    const rep1 = makeTile('dots', '7', 3);
    room.wall = [makeTile('winds', 'S', 0), rep3, rep2, rep1];

    // Step 1: Open Kong on Red Dragon -> draws 7 Dots -> immediately offers Concealed Kong on 7 Dots
    discardTile(room, 'p0', red0.id);
    submitClaim(room, 'p2', 'kong');
    let view = buildViewForPlayer(room, 'p2');
    expect(view.selfKongOptions).toHaveLength(1);
    expect(view.selfKongOptions[0]).toMatchObject({ kind: 'concealed', tileKey: 'dots:7' });

    // Step 2: Declare Concealed Kong on 7 Dots -> draws 3 Bamboo -> immediately offers Promoted Kong on 3 Bamboo
    const concealedRes = declareSelfKong(room, 'p2', 'dots:7');
    expect(concealedRes.ok).toBe(true);
    view = buildViewForPlayer(room, 'p2');
    expect(room.players[2].melds).toHaveLength(3); // 3 Bamboo Pong + Red Kong + 7 Dots Kong
    expect(view.selfKongOptions).toHaveLength(1);
    expect(view.selfKongOptions[0]).toMatchObject({ kind: 'promoted', tileKey: 'bamboo:3' });

    // Step 3: Declare Promoted Kong on 3 Bamboo -> upgrades Pong to 4-tile Kong and draws 9 Characters
    const promotedRes = declareSelfKong(room, 'p2', 'bamboo:3');
    expect(promotedRes.ok).toBe(true);
    const upgradedMeld = room.players[2].melds.find((m) => m.tiles[0].suit === 'bamboo')!;
    expect(upgradedMeld.type).toBe('kong');
    expect(upgradedMeld.tiles).toHaveLength(4);
    expect(buildViewForPlayer(room, 'p2').myLastDrawnTileId).toBe(rep3.id);
    expect(room.lastDrawWasReplacement).toBe(true);
  });

  it('auto-passes Pong/Chow instantly when autoPass is enabled, but NEVER skips a Win', () => {
    // 1) Auto-pass skips Pong/Chow with zero claim pause
    const room1 = makeRoom(3);
    room1.phase = 'playing';
    room1.turnSeatIndex = 0;
    room1.turnPhase = 'discard';
    room1.wall = [makeTile('winds', 'W', 0)];

    const fiveBamboo = makeTile('bamboo', '5', 0);
    room1.players[0].hand = [fiveBamboo, makeTile('dots', '1', 0)];
    room1.players[1].hand = [makeTile('bamboo', '4', 0), makeTile('bamboo', '6', 0)];
    room1.players[2].hand = [makeTile('bamboo', '5', 1), makeTile('bamboo', '5', 2)];

    setAutoPass(room1, 'p1', true);
    setAutoPass(room1, 'p2', true);

    discardTile(room1, 'p0', fiveBamboo.id);
    expect(room1.turnPhase).toBe('draw'); // No claim pause!
    expect(room1.turnSeatIndex).toBe(1);

    // 2) Auto-pass STILL pauses and prompts when the player can Win
    const room2 = makeRoom(2);
    room2.phase = 'playing';
    room2.turnSeatIndex = 0;
    room2.turnPhase = 'discard';
    room2.wall = [makeTile('winds', 'W', 0)];

    const winTile = makeTile('dots', '9', 0);
    room2.players[0].hand = [winTile, makeTile('winds', 'E', 0)];
    room2.players[1].hand = [
      makeTile('dots', '1', 0), makeTile('dots', '1', 1),
      makeTile('dots', '3', 0), makeTile('dots', '3', 1),
      makeTile('bamboo', '4', 0), makeTile('bamboo', '4', 1),
      makeTile('bamboo', '6', 0), makeTile('bamboo', '6', 1),
      makeTile('characters', '2', 0), makeTile('characters', '2', 1),
      makeTile('winds', 'N', 0), makeTile('winds', 'N', 1),
      makeTile('dots', '9', 1),
    ];

    setAutoPass(room2, 'p1', true);
    discardTile(room2, 'p0', winTile.id);
    expect(room2.turnPhase).toBe('claim');
    expect(buildViewForPlayer(room2, 'p1').myClaimOptions?.canWin).toBe(true);
  });

  it('enforces configurable draw buffer, auto-passes on expiry, and lets eligible players pause with Wait', () => {
    const room = makeRoom(3);
    expect(updateRules(room, 'p0', { discardBufferSeconds: 3 }).ok).toBe(true);
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.wall = [makeTile('winds', 'W', 0), makeTile('winds', 'N', 0)];

    // 1) Discard with NO claims still starts a 3s buffer blocking early Draw
    const noClaimTile = makeTile('winds', 'E', 0);
    room.players[0].hand = [noClaimTile, makeTile('dots', '1', 0)];
    room.players[1].hand = [makeTile('bamboo', '2', 0)];
    room.players[2].hand = [makeTile('characters', '9', 0)];

    discardTile(room, 'p0', noClaimTile.id, Date.now());
    expect(room.turnPhase).toBe('draw');
    expect(room.bufferEndsAt).not.toBeNull();
    expect(drawTile(room, 'p1').ok).toBe(false); // Blocked during buffer!

    // Once buffer expires, Draw succeeds
    expireDiscardBuffer(room);
    expect(room.bufferEndsAt).toBeNull();
    expect(drawTile(room, 'p1').ok).toBe(true);

    // 2) Discard WITH claim: non-eligible player cannot Wait; eligible player CAN Wait and pauses timer
    const fiveDots = makeTile('dots', '5', 0);
    room.players[1].hand = [fiveDots, makeTile('bamboo', '2', 0)];
    room.players[2].hand = [makeTile('dots', '5', 1), makeTile('dots', '5', 2)]; // Can Pong!
    room.players[0].hand = [makeTile('characters', '1', 0)]; // No claim

    discardTile(room, 'p1', fiveDots.id, Date.now());
    expect(room.turnPhase).toBe('claim');
    expect(callWait(room, 'p0').ok).toBe(false); // Non-eligible player cannot call Wait!

    const waitRes = callWait(room, 'p2');
    expect(waitRes.ok).toBe(true);
    expect(room.bufferEndsAt).toBeNull();
    expect(buildViewForPlayer(room, 'p0').bufferPausedBy).toEqual(['Player 2']);

    // Calling expireDiscardBuffer while paused does NOT auto-pass Player 2
    expect(expireDiscardBuffer(room).changed).toBe(false);
    expect(room.turnPhase).toBe('claim');

    // Player 2 decides to Pong -> clears pause and resolves
    submitClaim(room, 'p2', 'pong');
    expect(room.turnPhase).toBe('discard');
    expect(room.turnSeatIndex).toBe(2);
    expect(buildViewForPlayer(room, 'p0').bufferPausedBy).toEqual([]);
  });

  it('keeps Pong/Chow open for the next player after buffer expires until they claim or click Draw Tile', () => {
    const setupRoom = () => {
      const room = makeRoom(3);
      room.phase = 'playing';
      room.turnSeatIndex = 0;
      room.turnPhase = 'discard';
      room.wall = [makeTile('winds', 'W', 0), makeTile('winds', 'N', 0)];

      const fiveBamboo = makeTile('bamboo', '5', 0);
      room.players[0].hand = [fiveBamboo, makeTile('dots', '1', 0)];
      // Seat 1 (NEXT player) can BOTH Pong and Chow 5 Bamboo
      room.players[1].hand = [
        makeTile('bamboo', '4', 0),
        makeTile('bamboo', '5', 1),
        makeTile('bamboo', '5', 2),
        makeTile('bamboo', '6', 0),
      ];
      room.players[2].hand = [makeTile('characters', '9', 0)];

      discardTile(room, 'p0', fiveBamboo.id, Date.now());
      expireDiscardBuffer(room);
      return room;
    };

    // Case 1: After timer expires, Seat 1 STILL has Pong & Chow available and can Pong!
    const room1 = setupRoom();
    const view1 = buildViewForPlayer(room1, 'p1');
    expect(view1.myClaimOptions?.canPong).toBe(true);
    expect(view1.myClaimOptions?.chowOptions).toHaveLength(1);
    const pongRes = submitClaim(room1, 'p1', 'pong');
    expect(pongRes.ok).toBe(true);
    expect(room1.turnPhase).toBe('discard');
    expect(room1.players[1].melds[0].type).toBe('pong');

    // Case 2: Or Seat 1 can simply click Draw Tile directly (implicit pass + draw in 1 click)
    const room2 = setupRoom();
    const drawRes = drawTile(room2, 'p1');
    expect(drawRes.ok).toBe(true);
    expect(room2.turnPhase).toBe('discard');
    expect(room2.turnSeatIndex).toBe(1);
    expect(room2.pendingClaim).toBeNull();
  });
});
