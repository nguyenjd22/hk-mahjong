import type {
  FaanItem,
  HouseRules,
  Meld,
  ScoreResult,
  Suit,
  Tile,
  WindValue,
} from '@hk-mahjong/shared';

export const STARTING_MONEY = 400;

export const DEFAULT_HOUSE_RULES: HouseRules = {
  minFaan: 1,
  maxFaan: 8,
  allowHints: true,
  allowSevenPairs: true,
  allowThirteenOrphans: true,
};

/**
 * Returns { base, double } payout amounts for a winning hand of `faan` points:
 * - 1 faan: $2 / $4
 * - 2 faan: $4 / $8
 * - 3 faan: $8 / $16
 * - 4-5 faan: $16 / $32
 * - 6-7 faan: $32 / $64
 * - 8+ faan: $64 / $128
 */
export function getPayoutAmounts(faan: number): { base: number; double: number } {
  if (faan <= 0) return { base: 1, double: 2 };
  if (faan === 1) return { base: 2, double: 4 };
  if (faan === 2) return { base: 4, double: 8 };
  if (faan === 3) return { base: 8, double: 16 };
  if (faan <= 5) return { base: 16, double: 32 };
  if (faan <= 7) return { base: 32, double: 64 };
  return { base: 64, double: 128 };
}

/**
 * Calculates the Faan points currently visible on the table for a player
 * from their exposed melds (Dragon / Seat Wind / Round Wind pongs/kongs) and flowers.
 */
export function calculateVisibleFaan(params: {
  exposedMelds: Meld[];
  flowers: Tile[];
  seatWindIndex: number;
  roundWind: WindValue;
  maxFaan: number;
}): number {
  let faan = 0;
  const seatNum = params.seatWindIndex + 1;
  const seatWind = SEAT_WINDS[params.seatWindIndex];

  // Concealed hand (Mo Lok Dei) while no melds were claimed from opponents
  // (Concealed Kongs / An Kong keep Mo Lok Dei!)
  if (params.exposedMelds.every((m) => m.concealed)) {
    faan += 1;
  }

  // Flower points (including +1 for No Flowers)
  if (params.flowers.length === 0) {
    faan += 1;
  } else if (params.flowers.length === 8) {
    faan += params.maxFaan;
  } else {
    const flowerVals = new Set(params.flowers.map((f) => f.value));
    const hasAllFlowers = ['F1', 'F2', 'F3', 'F4'].every((v) => flowerVals.has(v));
    const hasAllSeasons = ['S1', 'S2', 'S3', 'S4'].every((v) => flowerVals.has(v));

    if (hasAllFlowers) {
      faan += 2;
    } else if (flowerVals.has(`F${seatNum}`)) {
      faan += 1;
    }

    if (hasAllSeasons) {
      faan += 2;
    } else if (flowerVals.has(`S${seatNum}`)) {
      faan += 1;
    }
  }

  // Exposed Dragon and Wind melds (Pong / Kong)
  for (const meld of params.exposedMelds) {
    if (meld.type !== 'pong' && meld.type !== 'kong') continue;
    const first = meld.tiles[0];
    if (!first) continue;

    if (first.suit === 'dragons') {
      faan += 1;
    } else if (first.suit === 'winds') {
      const wVal = first.value as WindValue;
      if (wVal === seatWind) faan += 1;
      if (wVal === params.roundWind) faan += 1;
    }
  }

  return Math.min(faan, params.maxFaan);
}

const SEAT_WINDS: WindValue[] = ['E', 'S', 'W', 'N'];

const ALL_34_KINDS: string[] = [
  ...Array.from({ length: 9 }, (_, i) => `dots:${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `bamboo:${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `characters:${i + 1}`),
  'winds:E',
  'winds:S',
  'winds:W',
  'winds:N',
  'dragons:R',
  'dragons:G',
  'dragons:W',
];

const THIRTEEN_ORPHAN_KINDS = new Set<string>([
  'dots:1',
  'dots:9',
  'bamboo:1',
  'bamboo:9',
  'characters:1',
  'characters:9',
  'winds:E',
  'winds:S',
  'winds:W',
  'winds:N',
  'dragons:R',
  'dragons:G',
  'dragons:W',
]);

interface AbstractMeld {
  type: 'chow' | 'pong' | 'kong';
  suit: Suit;
  values: string[];
}

interface HandDecomposition {
  pair: { suit: Suit; value: string };
  melds: AbstractMeld[];
}

export interface WinEvalContext {
  concealedTiles: Tile[];
  exposedMelds: Meld[];
  flowers: Tile[];
  seatIndex: number;
  roundWind: WindValue;
  isSelfDraw: boolean;
  isReplacementWin?: boolean;
  rules: HouseRules;
}

function tileKind(tile: Tile): string {
  return `${tile.suit}:${tile.value}`;
}

function parseKind(kind: string): { suit: Suit; value: string } {
  const [suit, value] = kind.split(':') as [Suit, string];
  return { suit, value };
}

function isSuited(suit: Suit): boolean {
  return suit === 'dots' || suit === 'bamboo' || suit === 'characters';
}

function isThirteenOrphans(counts: Map<string, number>, totalTiles: number): boolean {
  if (totalTiles !== 14) return false;
  for (const k of counts.keys()) {
    if (!THIRTEEN_ORPHAN_KINDS.has(k)) return false;
  }
  for (const req of THIRTEEN_ORPHAN_KINDS) {
    if ((counts.get(req) ?? 0) < 1) return false;
  }
  return true;
}

function isSevenPairs(counts: Map<string, number>, totalTiles: number): boolean {
  if (totalTiles !== 14) return false;
  for (const c of counts.values()) {
    if (c % 2 !== 0) return false;
  }
  return true;
}

function findConcealedMelds(counts: Map<string, number>): AbstractMeld[][] {
  // Find first canonical kind with count > 0
  let firstKind: string | null = null;
  for (const k of ALL_34_KINDS) {
    if ((counts.get(k) ?? 0) > 0) {
      firstKind = k;
      break;
    }
  }
  if (!firstKind) return [[]];

  const results: AbstractMeld[][] = [];
  const { suit, value } = parseKind(firstKind);
  const c = counts.get(firstKind) ?? 0;

  // Branch 1: Triplet (Pong)
  if (c >= 3) {
    counts.set(firstKind, c - 3);
    for (const rest of findConcealedMelds(counts)) {
      results.push([{ type: 'pong', suit, values: [value, value, value] }, ...rest]);
    }
    counts.set(firstKind, c);
  }

  // Branch 2: Sequence (Chow) for suited tiles 1..7
  if (isSuited(suit)) {
    const n = Number(value);
    if (n <= 7) {
      const k2 = `${suit}:${n + 1}`;
      const k3 = `${suit}:${n + 2}`;
      const c2 = counts.get(k2) ?? 0;
      const c3 = counts.get(k3) ?? 0;
      if (c2 >= 1 && c3 >= 1) {
        counts.set(firstKind, c - 1);
        counts.set(k2, c2 - 1);
        counts.set(k3, c3 - 1);
        for (const rest of findConcealedMelds(counts)) {
          results.push([
            { type: 'chow', suit, values: [String(n), String(n + 1), String(n + 2)] },
            ...rest,
          ]);
        }
        counts.set(firstKind, c);
        counts.set(k2, c2);
        counts.set(k3, c3);
      }
    }
  }

  return results;
}

function findStandardDecompositions(
  concealedTiles: Tile[],
  exposedMelds: Meld[]
): HandDecomposition[] {
  const expectedConcealed = 14 - 3 * exposedMelds.length;
  if (concealedTiles.length !== expectedConcealed) return [];

  const counts = new Map<string, number>();
  for (const t of concealedTiles) {
    if (t.suit === 'flowers') return [];
    const k = tileKind(t);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  const exposedAbstract: AbstractMeld[] = exposedMelds.map((m) => ({
    type: m.type,
    suit: m.tiles[0].suit,
    values: m.tiles.map((t) => t.value),
  }));

  const results: HandDecomposition[] = [];
  for (const k of ALL_34_KINDS) {
    const c = counts.get(k) ?? 0;
    if (c >= 2) {
      counts.set(k, c - 2);
      const concealedSolutions = findConcealedMelds(counts);
      for (const sol of concealedSolutions) {
        results.push({
          pair: parseKind(k),
          melds: [...exposedAbstract, ...sol],
        });
      }
      counts.set(k, c);
    }
  }

  return results;
}

function scoreFlowersAndWinBonuses(ctx: WinEvalContext): FaanItem[] {
  const items: FaanItem[] = [];
  const seatNum = ctx.seatIndex + 1; // 1=East, 2=South, 3=West, 4=North

  if (ctx.isSelfDraw) {
    items.push({ name: 'Self-Draw (Ji Mo)', faan: 1 });
    if (ctx.isReplacementWin) {
      items.push({ name: 'Flower / Kong Replacement Win', faan: 1 });
    }
  }

  if (ctx.flowers.length === 0) {
    items.push({ name: 'No Flowers (Mou Fa)', faan: 1 });
    return items;
  }

  if (ctx.flowers.length === 8) {
    items.push({ name: 'All 8 Flowers (Limit)', faan: ctx.rules.maxFaan });
    return items;
  }

  const flowerVals = new Set(ctx.flowers.map((f) => f.value));
  const hasAllFlowers = ['F1', 'F2', 'F3', 'F4'].every((v) => flowerVals.has(v));
  const hasAllSeasons = ['S1', 'S2', 'S3', 'S4'].every((v) => flowerVals.has(v));

  if (hasAllFlowers) {
    items.push({ name: 'Full Flower Bouquet', faan: 2 });
  } else if (flowerVals.has(`F${seatNum}`)) {
    items.push({ name: 'Seat Flower', faan: 1 });
  }

  if (hasAllSeasons) {
    items.push({ name: 'Full Season Bouquet', faan: 2 });
  } else if (flowerVals.has(`S${seatNum}`)) {
    items.push({ name: 'Seat Season', faan: 1 });
  }

  return items;
}

function scoreSuitPattern(allSuits: Set<Suit>, maxFaan: number): FaanItem[] {
  const numberedSuits = [...allSuits].filter((s) => isSuited(s));
  const hasHonors = allSuits.has('winds') || allSuits.has('dragons');

  if (numberedSuits.length === 0 && hasHonors) {
    return [{ name: 'All Honors (Ji Yat Sik)', faan: maxFaan }];
  }
  if (numberedSuits.length === 1 && !hasHonors) {
    return [{ name: 'Full Flush (Ching Yat Sik)', faan: 6 }];
  }
  if (numberedSuits.length === 1 && hasHonors) {
    return [{ name: 'Half Flush (Wan Yat Sik)', faan: 3 }];
  }
  return [];
}

function scoreStandardDecomposition(
  decomp: HandDecomposition,
  ctx: WinEvalContext
): ScoreResult {
  const breakdown: FaanItem[] = [];
  const allSuits = new Set<Suit>([decomp.pair.suit, ...decomp.melds.map((m) => m.suit)]);

  const dragonMelds = decomp.melds.filter((m) => m.suit === 'dragons');
  const windMelds = decomp.melds.filter((m) => m.suit === 'winds');

  // Limit / High honor hands
  if (windMelds.length === 4) {
    breakdown.push({ name: 'Big Four Winds (Daai Sei Hei)', faan: ctx.rules.maxFaan });
  } else if (windMelds.length === 3 && decomp.pair.suit === 'winds') {
    breakdown.push({ name: 'Small Four Winds (Siu Sei Hei)', faan: 6 });
  }

  if (dragonMelds.length === 3) {
    breakdown.push({ name: 'Big Three Dragons (Daai Saam Yuen)', faan: 8 });
  } else if (dragonMelds.length === 2 && decomp.pair.suit === 'dragons') {
    breakdown.push({ name: 'Small Three Dragons (Siu Saam Yuen)', faan: 5 });
  }

  // Suit patterns (All Honors / Full Flush / Half Flush)
  breakdown.push(...scoreSuitPattern(allSuits, ctx.rules.maxFaan));

  // Structure: All Pongs vs All Chows
  const allPongs = decomp.melds.every((m) => m.type === 'pong' || m.type === 'kong');
  const allChows = decomp.melds.every((m) => m.type === 'chow');
  if (allPongs) {
    breakdown.push({ name: 'All Pongs (Deoi Deoi Wu)', faan: 3 });
  } else if (allChows) {
    breakdown.push({ name: 'All Chows (Ping Wu)', faan: 1 });
  }

  // Concealed hand (no melds claimed from opponents / Mo Lok Dei — Concealed Kong keeps it!)
  if (ctx.exposedMelds.every((m) => m.concealed)) {
    breakdown.push({ name: 'Concealed Hand (Mo Lok Dei)', faan: 1 });
  }

  // Individual Dragon & Wind Pongs (skip if already counted in Big/Small Three Dragons)
  if (dragonMelds.length < 2 || (dragonMelds.length === 2 && decomp.pair.suit !== 'dragons')) {
    for (const dm of dragonMelds) {
      const dName =
        dm.values[0] === 'R' ? 'Red Dragon' : dm.values[0] === 'G' ? 'Green Dragon' : 'White Dragon';
      breakdown.push({ name: `${dName} Pong`, faan: 1 });
    }
  }

  const seatWind = SEAT_WINDS[ctx.seatIndex];
  for (const wm of windMelds) {
    const wVal = wm.values[0] as WindValue;
    if (wVal === seatWind) {
      breakdown.push({ name: `Seat Wind (${seatWind}) Pong`, faan: 1 });
    }
    if (wVal === ctx.roundWind) {
      breakdown.push({ name: `Round Wind (${ctx.roundWind}) Pong`, faan: 1 });
    }
  }

  breakdown.push(...scoreFlowersAndWinBonuses(ctx));

  const totalFaan = breakdown.reduce((sum, item) => sum + item.faan, 0);
  return {
    totalFaan,
    cappedFaan: Math.min(totalFaan, ctx.rules.maxFaan),
    breakdown,
  };
}

/**
 * Evaluates whether a hand is a valid winning Hong Kong Mahjong hand under `ctx.rules`.
 * Returns the highest-scoring ScoreResult if valid and >= rules.minFaan, otherwise null.
 */
export function evaluateWinningHand(ctx: WinEvalContext): ScoreResult | null {
  const candidates: ScoreResult[] = [];

  // 1) Check special concealed hands (only if 0 exposed melds and 14 concealed tiles)
  if (ctx.exposedMelds.length === 0 && ctx.concealedTiles.length === 14) {
    const counts = new Map<string, number>();
    let hasFlower = false;
    for (const t of ctx.concealedTiles) {
      if (t.suit === 'flowers') {
        hasFlower = true;
        break;
      }
      const k = tileKind(t);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    if (!hasFlower) {
      if (ctx.rules.allowThirteenOrphans && isThirteenOrphans(counts, 14)) {
        candidates.push({
          totalFaan: ctx.rules.maxFaan,
          cappedFaan: ctx.rules.maxFaan,
          breakdown: [{ name: 'Thirteen Orphans (Sap Saam Yiu)', faan: ctx.rules.maxFaan }],
        });
      }

      if (ctx.rules.allowSevenPairs && isSevenPairs(counts, 14)) {
        const allSuits = new Set<Suit>(ctx.concealedTiles.map((t) => t.suit));
        const breakdown: FaanItem[] = [
          { name: 'Seven Pairs (Chat Deoi Ji)', faan: 4 },
          ...scoreSuitPattern(allSuits, ctx.rules.maxFaan),
          ...scoreFlowersAndWinBonuses(ctx),
        ];
        const totalFaan = breakdown.reduce((sum, item) => sum + item.faan, 0);
        candidates.push({
          totalFaan,
          cappedFaan: Math.min(totalFaan, ctx.rules.maxFaan),
          breakdown,
        });
      }
    }
  }

  // 2) Check standard 4 melds + 1 pair decompositions
  const decomps = findStandardDecompositions(ctx.concealedTiles, ctx.exposedMelds);
  for (const decomp of decomps) {
    candidates.push(scoreStandardDecomposition(decomp, ctx));
  }

  if (candidates.length === 0) return null;

  // Pick the highest-scoring interpretation
  candidates.sort((a, b) => b.totalFaan - a.totalFaan);
  const best = candidates[0];

  // Enforce minimum faan house rule
  if (best.totalFaan < ctx.rules.minFaan) return null;

  // Chicken hand (0 faan when minFaan === 0)
  if (best.breakdown.length === 0) {
    best.breakdown.push({ name: 'Chicken Hand (Gai Wu)', faan: 0 });
  }

  return best;
}
