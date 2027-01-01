import { describe, it, expect } from 'vitest';
import type { HouseRules, Meld, Suit, Tile } from '@hk-mahjong/shared';
import {
  calculateVisibleFaan,
  DEFAULT_HOUSE_RULES,
  evaluateWinningHand,
  getPayoutAmounts,
} from './scoring.js';

let counter = 0;
function t(suit: Suit, value: string): Tile {
  counter += 1;
  return {
    id: `${suit}-${value}-${counter}`,
    suit,
    value,
    label: `${value} ${suit}`,
    symbol: '🀫',
  };
}

function makeMeld(type: 'chow' | 'pong' | 'kong', tiles: Tile[]): Meld {
  return { type, tiles, fromSeatIndex: 1 };
}

describe('HK Mahjong hand evaluator & Faan scoring (scoring.ts)', () => {
  it('scores Seven Pairs as 4 Faan when enabled, and rejects when disabled', () => {
    const sevenPairs: Tile[] = [
      t('dots', '1'), t('dots', '1'),
      t('dots', '5'), t('dots', '5'),
      t('bamboo', '2'), t('bamboo', '2'),
      t('bamboo', '8'), t('bamboo', '8'),
      t('characters', '3'), t('characters', '3'),
      t('winds', 'E'), t('winds', 'E'),
      t('dragons', 'R'), t('dragons', 'R'),
    ];

    const enabledRules: HouseRules = { ...DEFAULT_HOUSE_RULES, allowSevenPairs: true };
    const result = evaluateWinningHand({
      concealedTiles: sevenPairs,
      exposedMelds: [],
      flowers: [t('flowers', 'F2')], // non-seat flower for seat 0 -> 0 flower faan
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: enabledRules,
    });

    expect(result).not.toBeNull();
    expect(result!.totalFaan).toBe(4);
    expect(result!.breakdown.some((b) => b.name.includes('Seven Pairs') && b.faan === 4)).toBe(true);

    // Disabled -> not a valid standard hand
    const disabledRules: HouseRules = { ...DEFAULT_HOUSE_RULES, allowSevenPairs: false };
    const rejected = evaluateWinningHand({
      concealedTiles: sevenPairs,
      exposedMelds: [],
      flowers: [t('flowers', 'F2')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: disabledRules,
    });
    expect(rejected).toBeNull();
  });

  it('scores Thirteen Orphans at maxFaan when enabled, and respects 8 vs 10 cap', () => {
    const thirteenOrphans: Tile[] = [
      t('dots', '1'), t('dots', '9'),
      t('bamboo', '1'), t('bamboo', '9'),
      t('characters', '1'), t('characters', '9'),
      t('winds', 'E'), t('winds', 'S'), t('winds', 'W'), t('winds', 'N'),
      t('dragons', 'R'), t('dragons', 'G'), t('dragons', 'W'),
      t('dragons', 'R'), // duplicate
    ];

    const res8 = evaluateWinningHand({
      concealedTiles: thirteenOrphans,
      exposedMelds: [],
      flowers: [],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, maxFaan: 8 },
    });
    expect(res8?.cappedFaan).toBe(8);

    const res10 = evaluateWinningHand({
      concealedTiles: thirteenOrphans,
      exposedMelds: [],
      flowers: [],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, maxFaan: 10 },
    });
    expect(res10?.cappedFaan).toBe(10);
  });

  it('scores Half Flush (3) + Red Dragon Pong (1) + Self-Draw (1) + Seat Flower (1) = 6 Faan', () => {
    const exposedMelds: Meld[] = [
      makeMeld('pong', [t('dragons', 'R'), t('dragons', 'R'), t('dragons', 'R')]),
    ];
    const concealedTiles: Tile[] = [
      t('bamboo', '1'), t('bamboo', '2'), t('bamboo', '3'),
      t('bamboo', '4'), t('bamboo', '5'), t('bamboo', '6'),
      t('bamboo', '7'), t('bamboo', '8'), t('bamboo', '9'),
      t('bamboo', '2'), t('bamboo', '2'),
    ];

    const res = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F1')], // Seat 0 (East) -> Flower 1 matches!
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: true,
      rules: DEFAULT_HOUSE_RULES,
    });

    expect(res).not.toBeNull();
    expect(res!.totalFaan).toBe(6); // Half Flush(3) + Red Dragon(1) + Self-Draw(1) + Seat Flower(1)
    expect(res!.cappedFaan).toBe(6);
  });

  it('picks the higher-scoring decomposition when a hand can be read as All Pongs or All Chows', () => {
    // 2-2-2, 3-3-3, 4-4-4 Dots + 7-7-7 Bamboo + 9-9 Characters
    // Can be decomposed as 3 Chows (2-3-4 x3) + 1 Pong, OR 4 Pongs (All Pongs = 3 Faan)!
    const hand: Tile[] = [
      t('dots', '2'), t('dots', '2'), t('dots', '2'),
      t('dots', '3'), t('dots', '3'), t('dots', '3'),
      t('dots', '4'), t('dots', '4'), t('dots', '4'),
      t('bamboo', '7'), t('bamboo', '7'), t('bamboo', '7'),
      t('characters', '9'), t('characters', '9'),
    ];

    const res = evaluateWinningHand({
      concealedTiles: hand,
      exposedMelds: [],
      flowers: [t('flowers', 'F2')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: DEFAULT_HOUSE_RULES,
    });

    expect(res).not.toBeNull();
    expect(res!.breakdown.some((b) => b.name.includes('All Pongs'))).toBe(true);
    expect(res!.totalFaan).toBe(4); // All Pongs (3) + Concealed Hand (1)
  });

  it('enforces minFaan: rejects Chicken Hand at minFaan=3, allows at minFaan=0', () => {
    // Mixed suits, 1 exposed Chow + 1 exposed Pong -> 0 faan (with non-seat flower so no No-Flowers bonus)
    const exposedMelds: Meld[] = [
      makeMeld('chow', [t('dots', '1'), t('dots', '2'), t('dots', '3')]),
      makeMeld('pong', [t('bamboo', '5'), t('bamboo', '5'), t('bamboo', '5')]),
    ];
    const concealedTiles: Tile[] = [
      t('characters', '2'), t('characters', '3'), t('characters', '4'),
      t('dots', '7'), t('dots', '8'), t('dots', '9'),
      t('bamboo', '9'), t('bamboo', '9'),
    ];

    const at3 = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F3')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 3 },
    });
    expect(at3).toBeNull();

    const at0 = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F3')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 0 },
    });
    expect(at0).not.toBeNull();
    expect(at0!.totalFaan).toBe(0);
    expect(at0!.breakdown[0].name).toContain('Chicken Hand');

    // At minFaan=1: rejected with 0 faan, but accepted if player has a Seat Flower (+1)
    const at1Rejected = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F3')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(at1Rejected).toBeNull();

    const at1WithFlower = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F1')], // Seat 0 matching flower -> +1 Faan
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(at1WithFlower).not.toBeNull();
    expect(at1WithFlower!.totalFaan).toBe(1);
  });

  it('caps Full Flush (6) + All Pongs (3) + Self-Draw (1) at maxFaan', () => {
    const exposedMelds: Meld[] = [
      makeMeld('pong', [t('dots', '1'), t('dots', '1'), t('dots', '1')]),
    ];
    const concealedTiles: Tile[] = [
      t('dots', '3'), t('dots', '3'), t('dots', '3'),
      t('dots', '5'), t('dots', '5'), t('dots', '5'),
      t('dots', '7'), t('dots', '7'), t('dots', '7'),
      t('dots', '9'), t('dots', '9'),
    ];

    const res = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: true,
      rules: { ...DEFAULT_HOUSE_RULES, maxFaan: 8 },
    });

    expect(res).not.toBeNull();
    expect(res!.totalFaan).toBeGreaterThanOrEqual(10);
    expect(res!.cappedFaan).toBe(8);
  });

  it('awards +2 Faan (double wind bonus) for East Pong when East seat in East round, and +1 when South seat', () => {
    const exposedMelds: Meld[] = [
      makeMeld('pong', [t('winds', 'E'), t('winds', 'E'), t('winds', 'E')]),
      makeMeld('chow', [t('dots', '1'), t('dots', '2'), t('dots', '3')]),
    ];
    const concealedTiles: Tile[] = [
      t('bamboo', '2'), t('bamboo', '3'), t('bamboo', '4'),
      t('characters', '5'), t('characters', '6'), t('characters', '7'),
      t('dots', '9'), t('dots', '9'),
    ];

    // East seat (seatIndex 0) in East round -> Seat Wind (E) +1 AND Round Wind (E) +1 = 2 Faan
    const eastSeatRes = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F3')], // non-matching flower -> 0 flower faan
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(eastSeatRes).not.toBeNull();
    expect(eastSeatRes!.totalFaan).toBe(2);
    expect(eastSeatRes!.breakdown.map((b) => b.name)).toEqual([
      'Seat Wind (E) Pong',
      'Round Wind (E) Pong',
    ]);

    // South seat (seatIndex 1) in East round -> only Round Wind (E) +1 = 1 Faan
    const southSeatRes = evaluateWinningHand({
      concealedTiles,
      exposedMelds,
      flowers: [t('flowers', 'F3')], // non-matching flower for seat 1 -> 0 flower faan
      seatIndex: 1,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(southSeatRes).not.toBeNull();
    expect(southSeatRes!.totalFaan).toBe(1);
    expect(southSeatRes!.breakdown.map((b) => b.name)).toEqual(['Round Wind (E) Pong']);
  });

  it('matches the exact HK payout table across all Faan tiers', () => {
    expect(getPayoutAmounts(1)).toEqual({ base: 2, double: 4 });
    expect(getPayoutAmounts(2)).toEqual({ base: 4, double: 8 });
    expect(getPayoutAmounts(3)).toEqual({ base: 8, double: 16 });
    expect(getPayoutAmounts(4)).toEqual({ base: 16, double: 32 });
    expect(getPayoutAmounts(5)).toEqual({ base: 16, double: 32 });
    expect(getPayoutAmounts(6)).toEqual({ base: 32, double: 64 });
    expect(getPayoutAmounts(7)).toEqual({ base: 32, double: 64 });
    expect(getPayoutAmounts(8)).toEqual({ base: 64, double: 128 });
    expect(getPayoutAmounts(10)).toEqual({ base: 64, double: 128 });
  });

  it('tracks visible Faan including No Flowers (+1), Mo Lok Dei (+1), exposed melds, and flowers', () => {
    // Start of round, no flowers, no exposed melds -> No Flowers (+1) + Mo Lok Dei (+1) = 2 Faan
    expect(
      calculateVisibleFaan({
        exposedMelds: [],
        flowers: [],
        seatWindIndex: 0,
        roundWind: 'E',
        maxFaan: 8,
      })
    ).toBe(2);

    // Start of round, 1 non-seat flower, no exposed melds -> Mo Lok Dei (+1) = 1 Faan
    expect(
      calculateVisibleFaan({
        exposedMelds: [],
        flowers: [t('flowers', 'F2')],
        seatWindIndex: 0,
        roundWind: 'E',
        maxFaan: 8,
      })
    ).toBe(1);

    // Exposed melds (loses Mo Lok Dei) + Dragon (+1) + East/East (+2) + matching F1 (+1) = 4 Faan
    const visible = calculateVisibleFaan({
      exposedMelds: [
        makeMeld('pong', [t('dragons', 'R'), t('dragons', 'R'), t('dragons', 'R')]), // +1
        makeMeld('pong', [t('winds', 'E'), t('winds', 'E'), t('winds', 'E')]),       // +2 (East seat + East round)
        makeMeld('chow', [t('dots', '1'), t('dots', '2'), t('dots', '3')]),          // +0
      ],
      flowers: [t('flowers', 'F1'), t('flowers', 'S2')], // F1 matches seat 0 (+1), S2 does not (+0)
      seatWindIndex: 0,
      roundWind: 'E',
      maxFaan: 8,
    });
    expect(visible).toBe(4);
  });

  it('keeps Mo Lok Dei (+1 Faan) for a Concealed Kong (An Kong), but drops it for an Open Kong', () => {
    const concealedKong: Meld = {
      type: 'kong',
      tiles: [t('dots', '5'), t('dots', '5'), t('dots', '5'), t('dots', '5')],
      fromSeatIndex: 0,
      concealed: true,
    };
    const openKong: Meld = {
      type: 'kong',
      tiles: [t('dots', '5'), t('dots', '5'), t('dots', '5'), t('dots', '5')],
      fromSeatIndex: 1,
    };

    // Visible Faan: Concealed Kong keeps Mo Lok Dei (+1) + No Flowers (+1) = 2
    expect(
      calculateVisibleFaan({
        exposedMelds: [concealedKong],
        flowers: [],
        seatWindIndex: 0,
        roundWind: 'E',
        maxFaan: 8,
      })
    ).toBe(2);

    // Visible Faan: Open Kong drops Mo Lok Dei -> only No Flowers (+1) = 1
    expect(
      calculateVisibleFaan({
        exposedMelds: [openKong],
        flowers: [],
        seatWindIndex: 0,
        roundWind: 'E',
        maxFaan: 8,
      })
    ).toBe(1);

    // Final Win Score: Concealed Kong still awards Concealed Hand (Mo Lok Dei)
    const remaining11: Tile[] = [
      t('bamboo', '1'), t('bamboo', '2'), t('bamboo', '3'),
      t('characters', '4'), t('characters', '5'), t('characters', '6'),
      t('dots', '7'), t('dots', '8'), t('dots', '9'),
      t('winds', 'N'), t('winds', 'N'),
    ];
    const winWithConcealedKong = evaluateWinningHand({
      concealedTiles: remaining11,
      exposedMelds: [concealedKong],
      flowers: [t('flowers', 'F2')], // non-matching flower -> 0 flower faan
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(winWithConcealedKong).not.toBeNull();
    expect(winWithConcealedKong!.breakdown.some((b) => b.name.includes('Mo Lok Dei'))).toBe(true);
    expect(winWithConcealedKong!.totalFaan).toBe(1);

    // Open Kong with same tiles -> 0 Faan (rejected at minFaan = 1)
    const winWithOpenKong = evaluateWinningHand({
      concealedTiles: remaining11,
      exposedMelds: [openKong],
      flowers: [t('flowers', 'F2')],
      seatIndex: 0,
      roundWind: 'E',
      isSelfDraw: false,
      rules: { ...DEFAULT_HOUSE_RULES, minFaan: 1 },
    });
    expect(winWithOpenKong).toBeNull();
  });
});
