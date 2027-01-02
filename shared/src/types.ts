export type Suit = 'dots' | 'bamboo' | 'characters' | 'winds' | 'dragons' | 'flowers';

export type WindValue = 'E' | 'S' | 'W' | 'N';

export interface Tile {
  id: string;        // Unique ID per physical tile instance (e.g. "dots-5-0")
  suit: Suit;
  value: string;     // "1"-"9", "E"|"S"|"W"|"N", "R"|"G"|"W", "F1"-"F4"|"S1"-"S4"
  label: string;     // Human-readable display label (e.g. "5 Dots", "East")
  symbol: string;    // Unicode mahjong glyph or short badge
}

export type MeldType = 'chow' | 'pong' | 'kong';

export interface Meld {
  type: MeldType;
  tiles: Tile[];
  fromSeatIndex: number;
  /** True for Concealed Kong (An Kong) — keeps Mo Lok Dei (+1 Faan) */
  concealed?: boolean;
}

export interface HouseRules {
  minFaan: number;               // e.g. 0, 1, or 3
  maxFaan: number;               // e.g. 8 or 10
  allowHints: boolean;           // Allow players to use the AI Hint button
  allowSevenPairs: boolean;      // 7 pairs = 4 faan
  allowThirteenOrphans: boolean; // 13 orphans = maxFaan
}

export interface FaanItem {
  name: string;
  faan: number;
}

export interface ScoreResult {
  totalFaan: number;
  cappedFaan: number;
  breakdown: FaanItem[];
}

export type ClaimActionType = 'pass' | 'chow' | 'pong' | 'kong' | 'win';

export interface ChowOption {
  /** The 2 tile IDs from the player's hand that combine with the discard */
  handTileIds: [string, string];
  /** Human-readable preview, e.g. "3-4-5 Dots" */
  label: string;
}

export interface SelfKongOption {
  kind: 'concealed' | 'promoted';
  tileKey: string; // e.g. "dots:5"
  label: string;   // e.g. "5 Dots"
  sampleTile: Tile;
}

export interface ClaimOptionsForPlayer {
  discardTile: Tile;
  fromPlayerName: string;
  canWin: boolean;
  winPreview: ScoreResult | null;
  canPong: boolean;
  canKong: boolean;
  chowOptions: ChowOption[];
  /** True once this player has already submitted their choice for the current discard */
  hasResponded: boolean;
}

export interface PublicPlayer {
  playerId: string;
  name: string;
  isBot: boolean;
  seatIndex: number;   // Physical seat around the table (0..3)
  seatWind: WindValue; // Rotating wind relative to current dealer (E/S/W/N)
  connected: boolean;
  money: number;       // Current bankroll (starts at $400)
  visibleFaan: number; // Points currently visible from exposed melds + flowers
  handCount: number;   // Other players only see how many tiles you hold, never which ones
  flowers: Tile[];     // Publicly displayed bonus flower/season tiles
  melds: Meld[];       // Publicly exposed Chow/Pong/Kong melds
}

export interface DiscardEntry {
  tile: Tile;
  playerId: string;
  playerName: string;
}

export interface PlayerPayout {
  playerId: string;
  name: string;
  delta: number;      // Positive for winner, negative for payers
  newBalance: number;
}

export interface RoundResult {
  type: 'win' | 'draw';
  winnerPlayerId?: string;
  winnerName?: string;
  winType?: 'self_draw' | 'discard';
  discarderName?: string;
  winningTile?: Tile;
  winningHand?: Tile[];
  winningMelds?: Meld[];
  winningFlowers?: Tile[];
  score?: ScoreResult;
  payouts?: PlayerPayout[];
}

export interface RoomStateView {
  roomCode: string;
  phase: 'lobby' | 'playing' | 'round_over';
  hostPlayerId: string;
  rules: HouseRules;
  roundWind: WindValue;
  roundNumber: number;
  dealerSeatIndex: number;
  players: PublicPlayer[];
  myPlayerId: string;
  myHand: Tile[];               // Private: only sent to the owning player (auto-sorted)
  myLastDrawnTileId: string | null; // Highlighted red in your hand until you discard
  /** Private strategy toggle: skips Pong/Kong prompts (never skips Win; Chow still allowed) */
  myNoPongKong: boolean;
  /** True when this player is allowed to click Draw Tile right now */
  canDrawNow: boolean;
  turnSeatIndex: number;        // Which seat's turn it is
  turnPhase: 'draw' | 'replacement_draw' | 'discard' | 'claim';
  /** Present during 'replacement_draw' so the UI can show which flower triggered Bou Fa */
  lastDrawnFlower: Tile | null;
  wallRemaining: number;
  discards: DiscardEntry[];
  /** Present only when turnPhase === 'claim' and THIS player is eligible to claim */
  myClaimOptions: ClaimOptionsForPlayer | null;
  /** Non-null when it's your discard turn after a draw/deal and your hand is a valid win */
  selfDrawWinPreview: ScoreResult | null;
  /** Concealed or Promoted Kongs available during your own discard turn */
  selfKongOptions: SelfKongOption[];
  /** Populated when phase === 'round_over' */
  roundResult: RoundResult | null;
  /** Short status message describing the last notable event */
  lastEvent: string | null;
}

export interface RoomSummaryPlayer {
  name: string;
  isBot: boolean;
  seatWind: WindValue;
  connected: boolean;
  money: number;
}

export interface RoomSummary {
  roomCode: string;
  phase: 'lobby' | 'playing' | 'round_over';
  roundWind: WindValue;
  roundNumber: number;
  wallRemaining: number;
  players: RoomSummaryPlayer[];
}
