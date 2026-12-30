import { describe, it, expect } from 'vitest';
import { createFullDeck, shuffle } from './tiles.js';

describe('HK Mahjong deck (tiles.ts)', () => {
  it('creates exactly 144 tiles with unique IDs', () => {
    const deck = createFullDeck();
    expect(deck).toHaveLength(144);
    const ids = new Set(deck.map((t) => t.id));
    expect(ids.size).toBe(144);
  });

  it('has the right breakdown by suit', () => {
    const deck = createFullDeck();
    const countBySuit = (suit: string) => deck.filter((t) => t.suit === suit).length;

    expect(countBySuit('dots')).toBe(36);       // 1-9 x 4
    expect(countBySuit('bamboo')).toBe(36);     // 1-9 x 4
    expect(countBySuit('characters')).toBe(36); // 1-9 x 4
    expect(countBySuit('winds')).toBe(16);      // E/S/W/N x 4
    expect(countBySuit('dragons')).toBe(12);    // R/G/W x 4
    expect(countBySuit('flowers')).toBe(8);     // 4 Flowers + 4 Seasons
  });

  it('has 4 copies of every non-flower tile and 1 copy of every flower tile', () => {
    const deck = createFullDeck();
    const counts = new Map<string, number>();

    for (const tile of deck) {
      const key = `${tile.suit}:${tile.value}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    for (const [key, count] of counts.entries()) {
      if (key.startsWith('flowers:')) {
        expect(count, key).toBe(1);
      } else {
        expect(count, key).toBe(4);
      }
    }
  });

  it('shuffle preserves all 144 tiles without mutating the original array', () => {
    const original = createFullDeck();
    const originalIds = original.map((t) => t.id);

    const shuffled = shuffle(original);

    // Original array was not mutated
    expect(original.map((t) => t.id)).toEqual(originalIds);

    // Shuffled deck has the exact same set of tiles
    expect(shuffled).toHaveLength(144);
    expect(new Set(shuffled.map((t) => t.id))).toEqual(new Set(originalIds));
  });
});
