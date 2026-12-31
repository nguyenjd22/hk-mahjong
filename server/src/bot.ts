import type { ClaimActionType, Suit, Tile, WindValue } from '@hk-mahjong/shared';
import {
  getSeatWind,
  getSeatWindIndex,
  getSelfDrawWinPreview,
  getSelfKongOptions,
  type EnginePlayer,
  type EngineRoom,
} from './engine.js';
import { calculateVisibleFaan } from './scoring.js';

const WIND_INDEX: Record<string, number> = { E: 0, S: 1, W: 2, N: 3 };
const DRAGON_INDEX: Record<string, number> = { R: 0, G: 1, W: 2 };

export function tileToIndex(tile: Tile): number {
  switch (tile.suit) {
    case 'dots':
      return Number(tile.value) - 1; // 0..8
    case 'bamboo':
      return 9 + Number(tile.value) - 1; // 9..17
    case 'characters':
      return 18 + Number(tile.value) - 1; // 18..26
    case 'winds':
      return 27 + (WIND_INDEX[tile.value] ?? 0); // 27..30
    case 'dragons':
      return 31 + (DRAGON_INDEX[tile.value] ?? 0); // 31..33
    default:
      return -1;
  }
}

export function handToCounts(tiles: Tile[]): Int8Array {
  const counts = new Int8Array(34);
  for (const t of tiles) {
    const idx = tileToIndex(t);
    if (idx >= 0) counts[idx] += 1;
  }
  return counts;
}

/**
 * Extracts all pareto-optimal (melds, taatsu) pairs for a single numbered suit slice (9 tiles).
 */
function analyzeSuit(slice: Int8Array, pos: number, melds: number, taatsu: number, out: Array<[number, number]>) {
  while (pos < 9 && slice[pos] === 0) pos++;
  if (pos >= 9) {
    out.push([melds, taatsu]);
    return;
  }

  let branched = false;

  // 1) Triplet (Pong)
  if (slice[pos] >= 3) {
    slice[pos] -= 3;
    analyzeSuit(slice, pos, melds + 1, taatsu, out);
    slice[pos] += 3;
    branched = true;
  }

  // 2) Sequence (Chow)
  if (pos <= 6 && slice[pos] >= 1 && slice[pos + 1] >= 1 && slice[pos + 2] >= 1) {
    slice[pos] -= 1;
    slice[pos + 1] -= 1;
    slice[pos + 2] -= 1;
    analyzeSuit(slice, pos, melds + 1, taatsu, out);
    slice[pos] += 1;
    slice[pos + 1] += 1;
    slice[pos + 2] += 1;
    branched = true;
  }

  // 3) Pair taatsu
  if (slice[pos] >= 2) {
    slice[pos] -= 2;
    analyzeSuit(slice, pos, melds, taatsu + 1, out);
    slice[pos] += 2;
    branched = true;
  }

  // 4) Adjacent taatsu (e.g. 4-5)
  if (pos <= 7 && slice[pos] >= 1 && slice[pos + 1] >= 1) {
    slice[pos] -= 1;
    slice[pos + 1] -= 1;
    analyzeSuit(slice, pos, melds, taatsu + 1, out);
    slice[pos] += 1;
    slice[pos + 1] += 1;
    branched = true;
  }

  // 5) Gap taatsu (e.g. 4-6)
  if (pos <= 6 && slice[pos] >= 1 && slice[pos + 2] >= 1) {
    slice[pos] -= 1;
    slice[pos + 2] -= 1;
    analyzeSuit(slice, pos, melds, taatsu + 1, out);
    slice[pos] += 1;
    slice[pos + 2] += 1;
    branched = true;
  }

  // 6) Skip one tile as isolated (only needed if we could still form melds starting at pos+1)
  if (!branched || slice[pos] === 1) {
    const saved = slice[pos];
    slice[pos] = 0;
    analyzeSuit(slice, pos + 1, melds, taatsu, out);
    slice[pos] = saved;
  }
}

function bestSuitCombos(counts: Int8Array, offset: number): Array<[number, number]> {
  const slice = new Int8Array(9);
  for (let i = 0; i < 9; i++) slice[i] = counts[offset + i];
  const raw: Array<[number, number]> = [];
  analyzeSuit(slice, 0, 0, 0, raw);

  // Deduplicate keeping max taatsu for each meld count
  const bestByMelds = new Map<number, number>();
  for (const [m, t] of raw) {
    const prev = bestByMelds.get(m);
    if (prev === undefined || t > prev) {
      bestByMelds.set(m, t);
    }
  }
  return [...bestByMelds.entries()];
}

function standardShantenFromCounts(counts: Int8Array, exposedMelds: number): number {
  let best = 8;

  const evalNoPair = (hasPair: number) => {
    const s0 = bestSuitCombos(counts, 0);
    const s1 = bestSuitCombos(counts, 9);
    const s2 = bestSuitCombos(counts, 18);

    let honorMelds = 0;
    let honorTaatsu = 0;
    for (let i = 27; i < 34; i++) {
      if (counts[i] >= 3) honorMelds += 1;
      else if (counts[i] === 2) honorTaatsu += 1;
    }

    for (const [m0, t0] of s0) {
      for (const [m1, t1] of s1) {
        for (const [m2, t2] of s2) {
          const totalMelds = exposedMelds + m0 + m1 + m2 + honorMelds;
          const totalTaatsu = t0 + t1 + t2 + honorTaatsu;
          const effectiveTaatsu = Math.min(totalTaatsu, Math.max(0, 4 - totalMelds));
          const shanten = 8 - 2 * totalMelds - effectiveTaatsu - hasPair;
          if (shanten < best) best = shanten;
        }
      }
    }
  };

  // Evaluate with no pair extracted
  evalNoPair(0);

  // Evaluate extracting each possible pair
  for (let i = 0; i < 34; i++) {
    if (counts[i] >= 2) {
      counts[i] -= 2;
      evalNoPair(1);
      counts[i] += 2;
    }
  }

  return best;
}

function sevenPairsShanten(counts: Int8Array): number {
  let pairs = 0;
  for (let i = 0; i < 34; i++) {
    pairs += Math.floor(counts[i] / 2);
  }
  return 6 - pairs;
}

/**
 * Computes the Shanten number (-1 = winning hand, 0 = Tenpai / 1 tile away, 1 = 2 tiles away...).
 */
export function calculateShanten(tiles: Tile[], exposedMeldsCount: number): number {
  const counts = handToCounts(tiles);
  const std = standardShantenFromCounts(counts, exposedMeldsCount);
  if (exposedMeldsCount === 0) {
    return Math.min(std, sevenPairsShanten(counts));
  }
  return std;
}

/**
 * Builds an estimate of how many copies of each of the 34 tile kinds remain unseen
 * (4 minus bot's own hand, public discards, and all exposed melds).
 */
function getUnseenTileCounts(room: EngineRoom, bot: EnginePlayer): Int8Array {
  const rem = new Int8Array(34).fill(4);
  for (const t of bot.hand) {
    const idx = tileToIndex(t);
    if (idx >= 0) rem[idx] = Math.max(0, rem[idx] - 1);
  }
  for (const d of room.discards) {
    const idx = tileToIndex(d.tile);
    if (idx >= 0) rem[idx] = Math.max(0, rem[idx] - 1);
  }
  for (const p of room.players) {
    for (const m of p.melds) {
      for (const t of m.tiles) {
        const idx = tileToIndex(t);
        if (idx >= 0) rem[idx] = Math.max(0, rem[idx] - 1);
      }
    }
  }
  return rem;
}

/**
 * Counts how many unseen tiles strictly improve the Shanten of `counts` (Ukeire / tile acceptance).
 */
function calculateUkeire(
  counts: Int8Array,
  exposedMelds: number,
  currentShanten: number,
  unseen: Int8Array
): number {
  let acceptance = 0;
  for (let i = 0; i < 34; i++) {
    if (unseen[i] <= 0) continue;
    counts[i] += 1;
    const nextShanten =
      exposedMelds === 0
        ? Math.min(standardShantenFromCounts(counts, 0), sevenPairsShanten(counts))
        : standardShantenFromCounts(counts, exposedMelds);
    counts[i] -= 1;
    if (nextShanten < currentShanten) {
      acceptance += unseen[i];
    }
  }
  return acceptance;
}

function isValueHonor(tile: Tile, seatWind: WindValue, roundWind: WindValue): boolean {
  if (tile.suit === 'dragons') return true;
  if (tile.suit === 'winds') {
    return tile.value === seatWind || tile.value === roundWind;
  }
  return false;
}

/**
 * Tier 2 Defense: estimates how dangerous discarding `tile` is based on:
 * - Already-discarded tiles are much safer.
 * - If an opponent has 2+ exposed melds of a single suit (likely Flush!), avoid feeding that suit.
 */
export function calculateDiscardDanger(
  tile: Tile,
  room: EngineRoom,
  bot: EnginePlayer
): number {
  const idx = tileToIndex(tile);
  let danger = 0;

  // Check if already in discard pond (safer!)
  let discardCount = 0;
  const recentDiscards = room.discards.slice(-6);
  for (const d of room.discards) {
    if (tileToIndex(d.tile) === idx) discardCount += 1;
  }
  if (discardCount > 0) danger -= 14 * Math.min(discardCount, 3);
  if (recentDiscards.some((d) => tileToIndex(d.tile) === idx)) danger -= 10;

  // Check opponents for obvious Flush (2+ exposed melds all in one numbered suit)
  for (const opp of room.players) {
    if (opp.playerId === bot.playerId) continue;
    if (opp.melds.length < 2) continue;

    const meldSuits = new Set<Suit>(opp.melds.map((m) => m.tiles[0].suit));
    const numberedSuits = [...meldSuits].filter(
      (s) => s === 'dots' || s === 'bamboo' || s === 'characters'
    );
    if (numberedSuits.length === 1) {
      const flushSuit = numberedSuits[0];
      if (tile.suit === flushSuit) {
        const val = Number(tile.value);
        // Middle tiles (3-7) are most dangerous for a flush opponent
        danger += val >= 3 && val <= 7 ? 55 : 35;
      } else if (tile.suit === 'winds' || tile.suit === 'dragons') {
        // Honors can also feed a Half Flush
        danger += 15;
      }
    }
  }

  // Late game: slightly prefer dropping safe/outer tiles over live middle tiles
  if (room.wall.length < 30 && (tile.suit === 'dots' || tile.suit === 'bamboo' || tile.suit === 'characters')) {
    const val = Number(tile.value);
    if (val >= 3 && val <= 7 && discardCount === 0) {
      danger += 12;
    }
  }

  return danger;
}

/**
 * Evaluates HK Faan potential of keeping `counts` (value honors + dominant suit flush affinity).
 */
function calculateHkPotential(
  counts: Int8Array,
  bot: EnginePlayer,
  seatWind: WindValue,
  roundWind: WindValue
): number {
  let score = 0;

  // Bonus for keeping Dragon / Seat Wind / Round Wind pairs & triplets
  const seatIdx = 27 + (WIND_INDEX[seatWind] ?? 0);
  const roundIdx = 27 + (WIND_INDEX[roundWind] ?? 0);

  for (let i = 31; i <= 33; i++) {
    if (counts[i] >= 3) score += 28;
    else if (counts[i] === 2) score += 14;
  }
  if (counts[seatIdx] >= 3) score += 25;
  else if (counts[seatIdx] === 2) score += 12;
  if (counts[roundIdx] >= 3) score += 25;
  else if (counts[roundIdx] === 2) score += 12;

  // Flush affinity: count tiles per numbered suit (including exposed melds)
  const suitCounts = [0, 0, 0]; // dots, bamboo, characters
  for (let s = 0; s < 3; s++) {
    for (let i = 0; i < 9; i++) suitCounts[s] += counts[s * 9 + i];
  }
  for (const m of bot.melds) {
    const st = m.tiles[0].suit;
    if (st === 'dots') suitCounts[0] += 3;
    else if (st === 'bamboo') suitCounts[1] += 3;
    else if (st === 'characters') suitCounts[2] += 3;
  }
  const maxSuit = Math.max(...suitCounts);
  if (maxSuit >= 8) {
    score += (maxSuit - 7) * 18;
  }

  return score;
}

export type BotTurnDecision =
  | { type: 'draw' }
  | { type: 'win' }
  | { type: 'self_kong'; tileKey: string }
  | { type: 'discard'; tileId: string };

export function chooseBotTurnAction(room: EngineRoom, botPlayerId: string): BotTurnDecision | null {
  const bot = room.players.find((p) => p.playerId === botPlayerId);
  if (!bot || room.phase !== 'playing' || bot.seatIndex !== room.turnSeatIndex) return null;

  if (room.turnPhase === 'draw' || room.turnPhase === 'replacement_draw') {
    return { type: 'draw' };
  }
  if (room.turnPhase !== 'discard') return null;

  // 1) Always take a valid Self-Draw Win
  if (getSelfDrawWinPreview(room, bot)) {
    return { type: 'win' };
  }

  // 2) Consider Self-Kong (Concealed or Promoted) if it doesn't worsen shanten
  const kongOpts = getSelfKongOptions(room, bot);
  if (kongOpts.length > 0) {
    const seatWind = getSeatWind(room, bot.seatIndex);
    const currentShanten = calculateShanten(bot.hand, bot.melds.length);
    for (const opt of kongOpts) {
      if (isValueHonor(opt.sampleTile, seatWind, room.roundWind)) {
        return { type: 'self_kong', tileKey: opt.tileKey };
      }
      if (opt.kind === 'promoted') {
        return { type: 'self_kong', tileKey: opt.tileKey };
      }
      // Concealed Kong: only take if remaining tiles don't worsen shanten
      const remaining = bot.hand.filter((t) => `${t.suit}:${t.value}` !== opt.tileKey);
      if (calculateShanten(remaining, bot.melds.length + 1) <= currentShanten) {
        return { type: 'self_kong', tileKey: opt.tileKey };
      }
    }
  }

  // 3) Choose best discard using Tier 1 (Shanten + Ukeire + HK Faan) + Tier 2 (Danger defense)
  const seatWind = getSeatWind(room, bot.seatIndex);
  const unseen = getUnseenTileCounts(room, bot);
  const baseCounts = handToCounts(bot.hand);

  let bestTile: Tile = bot.hand[0];
  let bestScore = -Infinity;
  const evaluatedKinds = new Set<number>();

  for (const tile of bot.hand) {
    const idx = tileToIndex(tile);
    if (idx < 0 || evaluatedKinds.has(idx)) continue;
    evaluatedKinds.add(idx);

    baseCounts[idx] -= 1;
    const shanten =
      bot.melds.length === 0
        ? Math.min(standardShantenFromCounts(baseCounts, 0), sevenPairsShanten(baseCounts))
        : standardShantenFromCounts(baseCounts, bot.melds.length);
    const ukeire = calculateUkeire(baseCounts, bot.melds.length, shanten, unseen);
    const hkBonus = calculateHkPotential(baseCounts, bot, seatWind, room.roundWind);
    const danger = calculateDiscardDanger(tile, room, bot);
    baseCounts[idx] += 1;

    // Slight preference to drop isolated non-value winds over suited connectors
    const isolatedHonorBonus =
      tile.suit === 'winds' && !isValueHonor(tile, seatWind, room.roundWind) && baseCounts[idx] === 1
        ? 8
        : 0;

    const totalScore = -shanten * 1000 + ukeire * 12 + hkBonus + isolatedHonorBonus - danger;
    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestTile = tile;
    }
  }

  return { type: 'discard', tileId: bestTile.id };
}

export interface BotClaimDecision {
  action: ClaimActionType;
  chowHandTileIds?: [string, string];
}

export function chooseBotClaimAction(room: EngineRoom, botPlayerId: string): BotClaimDecision {
  if (room.phase !== 'playing' || room.turnPhase !== 'claim' || !room.pendingClaim) {
    return { action: 'pass' };
  }
  const bot = room.players.find((p) => p.playerId === botPlayerId);
  const elig = room.pendingClaim.eligible.get(botPlayerId);
  if (!bot || !elig) return { action: 'pass' };

  // 1) Always take a Win!
  if (elig.canWin) {
    return { action: 'win' };
  }

  const discardTile = room.pendingClaim.discardTile;
  const seatWind = getSeatWind(room, bot.seatIndex);
  const seatWindIdx = getSeatWindIndex(room, bot.seatIndex);
  const currentShanten = calculateShanten(bot.hand, bot.melds.length);

  // Helper: what visible Faan will the bot have AFTER exposing a meld?
  // Prevents the bot from breaking Mo Lok Dei (+1) and trapping itself below minFaan!
  const visibleFaanAfterMeld = (meldType: 'chow' | 'pong' | 'kong'): number => {
    const fakeMeld = {
      type: meldType,
      tiles: [discardTile, discardTile, discardTile],
      fromSeatIndex: room.pendingClaim!.discarderSeatIndex,
    };
    return calculateVisibleFaan({
      exposedMelds: [...bot.melds, fakeMeld],
      flowers: bot.flowers,
      seatWindIndex: seatWindIdx,
      roundWind: room.roundWind,
      maxFaan: room.rules.maxFaan,
    });
  };

  const isHonorValue = isValueHonor(discardTile, seatWind, room.roundWind);

  // 2) Consider Open Kong
  if (elig.canKong) {
    const faanAfter = visibleFaanAfterMeld('kong');
    if (isHonorValue || faanAfter >= room.rules.minFaan) {
      const rem = bot.hand.filter((t) => tileToIndex(t) !== tileToIndex(discardTile));
      if (calculateShanten(rem, bot.melds.length + 1) <= currentShanten) {
        return { action: 'kong' };
      }
    }
  }

  // 3) Consider Pong
  if (elig.canPong) {
    const faanAfter = visibleFaanAfterMeld('pong');
    if (isHonorValue) {
      return { action: 'pong' };
    }
    if (faanAfter >= room.rules.minFaan) {
      const rem = [...bot.hand];
      let removed = 0;
      for (let i = rem.length - 1; i >= 0 && removed < 2; i--) {
        if (tileToIndex(rem[i]) === tileToIndex(discardTile)) {
          rem.splice(i, 1);
          removed += 1;
        }
      }
      if (calculateShanten(rem, bot.melds.length + 1) < currentShanten) {
        return { action: 'pong' };
      }
    }
  }

  // 4) Consider Chow (only if it strictly improves Shanten AND doesn't trap bot below minFaan)
  if (elig.chowOptions.length > 0) {
    const faanAfter = visibleFaanAfterMeld('chow');
    if (faanAfter >= room.rules.minFaan) {
      let bestOpt = elig.chowOptions[0];
      let bestShanten = Infinity;
      for (const opt of elig.chowOptions) {
        const rem = bot.hand.filter(
          (t) => t.id !== opt.handTileIds[0] && t.id !== opt.handTileIds[1]
        );
        const s = calculateShanten(rem, bot.melds.length + 1);
        if (s < bestShanten) {
          bestShanten = s;
          bestOpt = opt;
        }
      }
      if (bestShanten < currentShanten) {
        return { action: 'chow', chowHandTileIds: bestOpt.handTileIds };
      }
    }
  }

  return { action: 'pass' };
}
