import { describe, it, expect } from 'vitest';
import type { Suit, Tile } from '@hk-mahjong/shared';
import {
  addBotToRoom,
  createDefaultRules,
  declareSelfDrawWin,
  declareSelfKong,
  discardTile,
  drawTile,
  removeBotFromRoom,
  startGame,
  STARTING_MONEY,
  submitClaim,
  type EngineRoom,
} from './engine.js';
import {
  calculateDiscardDanger,
  calculateShanten,
  chooseBotClaimAction,
  chooseBotTurnAction,
} from './bot.js';

let seq = 0;
function makeTile(suit: Suit, value: string): Tile {
  seq += 1;
  return {
    id: `${suit}-${value}-${seq}`,
    suit,
    value,
    label: `${value} ${suit}`,
    symbol: '🀫',
  };
}

function make4BotRoom(): EngineRoom {
  const room: EngineRoom = {
    roomCode: 'BOTS',
    phase: 'lobby',
    hostPlayerId: 'bot-host',
    rules: createDefaultRules(),
    roundWind: 'E',
    roundNumber: 1,
    dealerSeatIndex: 0,
    players: [
      {
        playerId: 'bot-host',
        socketId: null,
        name: 'Bot Host',
        isBot: true,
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

  addBotToRoom(room, 'bot-host');
  addBotToRoom(room, 'bot-host');
  addBotToRoom(room, 'bot-host');
  return room;
}

describe('Tier 1 & Tier 2 Mahjong Bot (bot.ts)', () => {
  it('computes accurate Shanten numbers for winning (-1), tenpai (0), and Seven Pairs hands', () => {
    const winningHand = [
      makeTile('dots', '1'), makeTile('dots', '2'), makeTile('dots', '3'),
      makeTile('bamboo', '4'), makeTile('bamboo', '5'), makeTile('bamboo', '6'),
      makeTile('characters', '7'), makeTile('characters', '8'), makeTile('characters', '9'),
      makeTile('dragons', 'R'), makeTile('dragons', 'R'), makeTile('dragons', 'R'),
      makeTile('winds', 'E'), makeTile('winds', 'E'),
    ];
    expect(calculateShanten(winningHand, 0)).toBe(-1);

    // Drop 1 tile from pair -> Tenpai (0 shanten)
    expect(calculateShanten(winningHand.slice(0, 13), 0)).toBe(0);

    // Seven Pairs tenpai (6 pairs + 1 single = 0 shanten)
    const sevenPairsTenpai = [
      makeTile('dots', '1'), makeTile('dots', '1'),
      makeTile('dots', '4'), makeTile('dots', '4'),
      makeTile('bamboo', '2'), makeTile('bamboo', '2'),
      makeTile('bamboo', '8'), makeTile('bamboo', '8'),
      makeTile('characters', '5'), makeTile('characters', '5'),
      makeTile('winds', 'N'), makeTile('winds', 'N'),
      makeTile('dragons', 'G'),
    ];
    expect(calculateShanten(sevenPairsTenpai, 0)).toBe(0);
  });

  it('discards an isolated useless wind instead of breaking a Tenpai hand', () => {
    const room = make4BotRoom();
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.wall = [makeTile('dots', '5')];

    const uselessWest = makeTile('winds', 'W');
    room.players[0].hand = [
      makeTile('dots', '1'), makeTile('dots', '2'), makeTile('dots', '3'),
      makeTile('bamboo', '4'), makeTile('bamboo', '5'), makeTile('bamboo', '6'),
      makeTile('characters', '7'), makeTile('characters', '8'), makeTile('characters', '9'),
      makeTile('dragons', 'R'), makeTile('dragons', 'R'), makeTile('dragons', 'R'),
      makeTile('dots', '9'),
      uselessWest,
    ];

    const decision = chooseBotTurnAction(room, 'bot-host');
    expect(decision).toEqual({ type: 'discard', tileId: uselessWest.id });
  });

  it('Tier 2 Defense: scores tiles of an opponent flush suit as much more dangerous', () => {
    const room = make4BotRoom();
    room.phase = 'playing';
    // Opponent 1 has 2 exposed Bamboo melds -> obvious Bamboo flush!
    room.players[1].melds = [
      {
        type: 'pong',
        tiles: [makeTile('bamboo', '2'), makeTile('bamboo', '2'), makeTile('bamboo', '2')],
        fromSeatIndex: 0,
      },
      {
        type: 'chow',
        tiles: [makeTile('bamboo', '7'), makeTile('bamboo', '8'), makeTile('bamboo', '9')],
        fromSeatIndex: 0,
      },
    ];

    const liveFiveBamboo = makeTile('bamboo', '5');
    const safeDots = makeTile('dots', '1');
    room.discards.push({ tile: makeTile('dots', '1'), playerId: 'p2', playerName: 'Bot Mei' });

    const bambooDanger = calculateDiscardDanger(liveFiveBamboo, room, room.players[0]);
    const dotsDanger = calculateDiscardDanger(safeDots, room, room.players[0]);
    expect(bambooDanger).toBeGreaterThan(dotsDanger + 40);
  });

  it('HK Faan Awareness: passes a 0-Faan Chow that would break Mo Lok Dei, but Pongs a Red Dragon', () => {
    const room = make4BotRoom();
    room.phase = 'playing';
    room.turnSeatIndex = 0;
    room.turnPhase = 'discard';
    room.rules.minFaan = 1;
    room.wall = [makeTile('winds', 'N')];

    // Seat 1 has 1 non-matching flower (so 0 flower faan; only Mo Lok Dei gives +1 Faan!)
    const bot1 = room.players[1];
    bot1.flowers = [makeTile('flowers', 'F1')]; // Seat 1 is South (#2), so F1 gives 0 faan
    bot1.hand = [
      makeTile('dots', '4'), makeTile('dots', '6'),
      makeTile('bamboo', '1'), makeTile('bamboo', '3'),
      makeTile('characters', '7'), makeTile('characters', '9'),
      makeTile('dragons', 'R'), makeTile('dragons', 'R'),
      makeTile('winds', 'N'), makeTile('winds', 'W'),
      makeTile('dots', '9'), makeTile('bamboo', '8'), makeTile('characters', '2'),
    ];

    // Case 1: Seat 0 discards 5 Dots -> Chow would break Mo Lok Dei and leave bot1 at 0 Faan!
    const fiveDots = makeTile('dots', '5');
    room.players[0].hand = [fiveDots, makeTile('winds', 'E')];
    discardTile(room, room.players[0].playerId, fiveDots.id);
    expect(chooseBotClaimAction(room, bot1.playerId).action).toBe('pass');

    // Case 2: Seat 0 discards Red Dragon -> Pong gives +1 Faan directly, so bot1 takes it!
    room.turnPhase = 'discard';
    room.turnSeatIndex = 0;
    room.pendingClaim = null;
    const redDragon = makeTile('dragons', 'R');
    room.players[0].hand = [redDragon, makeTile('winds', 'E')];
    discardTile(room, room.players[0].playerId, redDragon.id);
    expect(chooseBotClaimAction(room, bot1.playerId).action).toBe('pong');
  });

  it('can add and remove bots cleanly in lobby', () => {
    const room = make4BotRoom();
    expect(room.players).toHaveLength(4);
    expect(addBotToRoom(room, 'bot-host').ok).toBe(false); // Full
    const botId = room.players[3].playerId;
    expect(removeBotFromRoom(room, 'bot-host', botId).ok).toBe(true);
    expect(room.players).toHaveLength(3);
  });

  it('4-Bot Simulation: plays 10 full rounds cleanly without deadlocks or invalid moves', () => {
    const room = make4BotRoom();
    let wins = 0;
    let draws = 0;

    for (let round = 0; round < 10; round++) {
      const startRes = startGame(room);
      expect(startRes.ok).toBe(true);

      let steps = 0;
      const MAX_STEPS = 600;

      while (room.phase === 'playing' && steps < MAX_STEPS) {
        steps += 1;

        if (room.turnPhase === 'claim' && room.pendingClaim) {
          const eligibleIds = [...room.pendingClaim.eligible.keys()].filter(
            (pid) => !room.pendingClaim!.responses.has(pid)
          );
          expect(eligibleIds.length).toBeGreaterThan(0);

          for (const pid of eligibleIds) {
            if (room.turnPhase !== 'claim' || !room.pendingClaim) break;
            const choice = chooseBotClaimAction(room, pid);
            const res = submitClaim(room, pid, choice.action, choice.chowHandTileIds);
            expect(res.ok, res.error).toBe(true);
          }
        } else {
          const activePlayer = room.players.find((p) => p.seatIndex === room.turnSeatIndex)!;
          const decision = chooseBotTurnAction(room, activePlayer.playerId);
          expect(decision).not.toBeNull();

          if (decision!.type === 'draw') {
            expect(drawTile(room, activePlayer.playerId).ok).toBe(true);
          } else if (decision!.type === 'win') {
            expect(declareSelfDrawWin(room, activePlayer.playerId).ok).toBe(true);
          } else if (decision!.type === 'self_kong') {
            expect(declareSelfKong(room, activePlayer.playerId, decision!.tileKey).ok).toBe(true);
          } else if (decision!.type === 'discard') {
            expect(discardTile(room, activePlayer.playerId, decision!.tileId).ok).toBe(true);
          }
        }
      }

      expect(steps).toBeLessThan(MAX_STEPS);
      expect(room.phase).toBe('round_over');
      expect(room.roundResult).not.toBeNull();
      if (room.roundResult!.type === 'win') wins += 1;
      else draws += 1;
    }

    // Bots should finish all 10 rounds and win at least once!
    expect(wins + draws).toBe(10);
    expect(wins).toBeGreaterThanOrEqual(1);
  });
});
