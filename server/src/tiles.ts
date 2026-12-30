import type { Tile } from '@hk-mahjong/shared';

const DOTS_SYMBOLS = ['🀙', '🀚', '🀛', '🀜', '🀝', '🀞', '🀟', '🀠', '🀡'];
const BAMBOO_SYMBOLS = ['🀐', '🀑', '🀒', '🀓', '🀔', '🀕', '🀖', '🀗', '🀘'];
const CHAR_SYMBOLS = ['🀇', '🀈', '🀉', '🀊', '🀋', '🀌', '🀍', '🀎', '🀏'];

/**
 * Creates a full 144-tile Hong Kong Mahjong set:
 * - 3 suits (Dots, Bamboo, Characters) 1-9 x 4 copies = 108
 * - 4 Winds x 4 copies = 16
 * - 3 Dragons x 4 copies = 12
 * - 8 Flowers & Seasons x 1 copy = 8
 */
export function createFullDeck(): Tile[] {
  const deck: Tile[] = [];

  for (let copy = 0; copy < 4; copy++) {
    for (let n = 1; n <= 9; n++) {
      deck.push({
        id: `dots-${n}-${copy}`,
        suit: 'dots',
        value: String(n),
        label: `${n} Dots`,
        symbol: DOTS_SYMBOLS[n - 1],
      });
      deck.push({
        id: `bamboo-${n}-${copy}`,
        suit: 'bamboo',
        value: String(n),
        label: `${n} Bamboo`,
        symbol: BAMBOO_SYMBOLS[n - 1],
      });
      deck.push({
        id: `characters-${n}-${copy}`,
        suit: 'characters',
        value: String(n),
        label: `${n} Char`,
        symbol: CHAR_SYMBOLS[n - 1],
      });
    }

    const winds: Array<[string, string, string]> = [
      ['E', 'East', '🀀'],
      ['S', 'South', '🀁'],
      ['W', 'West', '🀂'],
      ['N', 'North', '🀃'],
    ];
    for (const [val, label, symbol] of winds) {
      deck.push({ id: `winds-${val}-${copy}`, suit: 'winds', value: val, label, symbol });
    }

    const dragons: Array<[string, string, string]> = [
      ['R', 'Red Dragon', '🀄'],
      ['G', 'Green Dragon', '🀅'],
      ['W', 'White Dragon', '🀆'],
    ];
    for (const [val, label, symbol] of dragons) {
      deck.push({ id: `dragons-${val}-${copy}`, suit: 'dragons', value: val, label, symbol });
    }
  }

  const flowers: Array<[string, string, string]> = [
    ['F1', 'Plum (1)', '🀢'],
    ['F2', 'Orchid (2)', '🀣'],
    ['F3', 'Chrysanthemum (3)', '🀤'],
    ['F4', 'Bamboo (4)', '🀥'],
    ['S1', 'Spring (1)', '🀦'],
    ['S2', 'Summer (2)', '🀧'],
    ['S3', 'Autumn (3)', '🀨'],
    ['S4', 'Winter (4)', '🀩'],
  ];
  for (const [val, label, symbol] of flowers) {
    deck.push({ id: `flowers-${val}-0`, suit: 'flowers', value: val, label, symbol });
  }

  return deck;
}

/** Fisher-Yates in-place shuffle */
export function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
