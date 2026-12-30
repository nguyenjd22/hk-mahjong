export type Suit = 'dots' | 'bamboo' | 'characters' | 'winds' | 'dragons' | 'flowers';

export interface Tile {
  id: string;        // Unique ID per physical tile instance (e.g. "dots-5-0")
  suit: Suit;
  value: string;     // "1"-"9", "E"|"S"|"W"|"N", "R"|"G"|"W", "F1"-"F4"|"S1"-"S4"
  label: string;     // Human-readable display label (e.g. "5 Dots", "East")
  symbol: string;    // Unicode mahjong glyph or short badge
}

export interface PublicPlayer {
  playerId: string;
  name: string;
  seatIndex: number; // 0=East, 1=South, 2=West, 3=North
  connected: boolean;
  handCount: number; // Other players only see how many tiles you hold, never which ones
}

export interface DiscardEntry {
  tile: Tile;
  playerId: string;
  playerName: string;
}

export interface RoomStateView {
  roomCode: string;
  phase: 'lobby' | 'playing';
  hostPlayerId: string;
  players: PublicPlayer[];
  myPlayerId: string;
  myHand: Tile[];             // Private: only sent to the owning player
  turnSeatIndex: number;      // Which seat's turn it is
  turnPhase: 'draw' | 'discard';
  wallRemaining: number;
  discards: DiscardEntry[];
}
