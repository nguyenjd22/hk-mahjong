import type { DragEvent, TouchEvent } from 'react';
import type { Tile } from '@hk-mahjong/shared';

const RED = '#c62828';
const GREEN = '#1b7a43';
const BLUE = '#1a4d8f';
const INK = '#1c2430';
const GOLD = '#c88a1e';

const CHAR_NUMERALS: Record<string, string> = {
  '1': '一',
  '2': '二',
  '3': '三',
  '4': '四',
  '5': '五',
  '6': '六',
  '7': '七',
  '8': '八',
  '9': '九',
};

const WIND_CHARS: Record<string, string> = {
  E: '東',
  S: '南',
  W: '西',
  N: '北',
};

const FLOWER_META: Record<string, { num: string; char: string; color: string; isSeason: boolean }> = {
  F1: { num: '1', char: '梅', color: RED, isSeason: false },
  F2: { num: '2', char: '蘭', color: RED, isSeason: false },
  F3: { num: '3', char: '菊', color: RED, isSeason: false },
  F4: { num: '4', char: '竹', color: RED, isSeason: false },
  S1: { num: '1', char: '春', color: BLUE, isSeason: true },
  S2: { num: '2', char: '夏', color: BLUE, isSeason: true },
  S3: { num: '3', char: '秋', color: BLUE, isSeason: true },
  S4: { num: '4', char: '冬', color: BLUE, isSeason: true },
};

function DotCircle({ cx, cy, r, color }: { cx: number; cy: number; r: number; color: string }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill={color} />
      <circle cx={cx} cy={cy} r={r * 0.62} fill="none" stroke="#fcfaf2" strokeWidth={Math.max(1.2, r * 0.16)} />
      <circle cx={cx} cy={cy} r={r * 0.24} fill="#fcfaf2" />
    </g>
  );
}

function renderDots(value: string) {
  switch (value) {
    case '1':
      return (
        <g>
          <circle cx={30} cy={42} r={20} fill={GREEN} />
          <circle cx={30} cy={42} r={16.5} fill="none" stroke="#fcfaf2" strokeWidth={1.6} strokeDasharray="3 2.2" />
          <circle cx={30} cy={42} r={11.5} fill={RED} />
          <circle cx={30} cy={42} r={6.5} fill="none" stroke="#fcfaf2" strokeWidth={1.5} />
          <circle cx={30} cy={42} r={2.8} fill={GOLD} />
        </g>
      );
    case '2':
      return (
        <g>
          <DotCircle cx={30} cy={24} r={11} color={GREEN} />
          <DotCircle cx={30} cy={60} r={11} color={BLUE} />
        </g>
      );
    case '3':
      return (
        <g>
          <DotCircle cx={17} cy={19} r={9.2} color={BLUE} />
          <DotCircle cx={30} cy={42} r={9.2} color={RED} />
          <DotCircle cx={43} cy={65} r={9.2} color={GREEN} />
        </g>
      );
    case '4':
      return (
        <g>
          <DotCircle cx={19} cy={25} r={9.5} color={BLUE} />
          <DotCircle cx={41} cy={25} r={9.5} color={GREEN} />
          <DotCircle cx={19} cy={59} r={9.5} color={GREEN} />
          <DotCircle cx={41} cy={59} r={9.5} color={BLUE} />
        </g>
      );
    case '5':
      return (
        <g>
          <DotCircle cx={17} cy={20} r={8.2} color={BLUE} />
          <DotCircle cx={43} cy={20} r={8.2} color={GREEN} />
          <DotCircle cx={30} cy={42} r={8.2} color={RED} />
          <DotCircle cx={17} cy={64} r={8.2} color={GREEN} />
          <DotCircle cx={43} cy={64} r={8.2} color={BLUE} />
        </g>
      );
    case '6':
      return (
        <g>
          <DotCircle cx={20} cy={19} r={7.8} color={GREEN} />
          <DotCircle cx={40} cy={19} r={7.8} color={GREEN} />
          <DotCircle cx={20} cy={47} r={7.8} color={RED} />
          <DotCircle cx={40} cy={47} r={7.8} color={RED} />
          <DotCircle cx={20} cy={66} r={7.8} color={RED} />
          <DotCircle cx={40} cy={66} r={7.8} color={RED} />
        </g>
      );
    case '7':
      return (
        <g>
          <DotCircle cx={15} cy={16} r={7} color={GREEN} />
          <DotCircle cx={30} cy={22} r={7} color={GREEN} />
          <DotCircle cx={45} cy={28} r={7} color={GREEN} />
          <DotCircle cx={20} cy={49} r={7.4} color={RED} />
          <DotCircle cx={40} cy={49} r={7.4} color={RED} />
          <DotCircle cx={20} cy={67} r={7.4} color={RED} />
          <DotCircle cx={40} cy={67} r={7.4} color={RED} />
        </g>
      );
    case '8':
      return (
        <g>
          {[15, 33, 51, 69].map((y) => (
            <g key={y}>
              <DotCircle cx={20} cy={y} r={7} color={BLUE} />
              <DotCircle cx={40} cy={y} r={7} color={BLUE} />
            </g>
          ))}
        </g>
      );
    case '9':
      return (
        <g>
          {[14, 30, 46].map((x) => (
            <g key={x}>
              <DotCircle cx={x} cy={19} r={6.8} color={GREEN} />
              <DotCircle cx={x} cy={42} r={6.8} color={RED} />
              <DotCircle cx={x} cy={65} r={6.8} color={BLUE} />
            </g>
          ))}
        </g>
      );
    default:
      return null;
  }
}

function BambooStick({
  cx,
  cy,
  h = 22,
  w = 6.5,
  color,
  rotate = 0,
}: {
  cx: number;
  cy: number;
  h?: number;
  w?: number;
  color: string;
  rotate?: number;
}) {
  return (
    <g transform={`translate(${cx}, ${cy}) rotate(${rotate})`}>
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={w / 2} fill={color} />
      <line x1={-w / 2 + 0.5} y1={0} x2={w / 2 - 0.5} y2={0} stroke="#fcfaf2" strokeWidth={1.6} />
      <line x1={0} y1={-h / 2 + 3} x2={0} y2={-2} stroke="#fcfaf2" strokeWidth={1.1} strokeLinecap="round" />
      <line x1={0} y1={2} x2={0} y2={h / 2 - 3} stroke="#fcfaf2" strokeWidth={1.1} strokeLinecap="round" />
    </g>
  );
}

function renderBamboo(value: string) {
  switch (value) {
    case '1':
      // Classic stylized 1-Bamboo sparrow/peacock emblem
      return (
        <g>
          {/* Tail feathers */}
          <path d="M30 50 L17 72 L25 69 L30 75 L35 69 L43 72 Z" fill={GREEN} />
          <path d="M30 52 L24 68 L30 71 L36 68 Z" fill={RED} />
          {/* Body */}
          <ellipse cx={30} cy={43} rx={11} ry={13} fill={GREEN} />
          {/* Wing */}
          <path d="M21 39 Q30 33 39 39 Q35 50 30 51 Q25 50 21 39 Z" fill={BLUE} />
          {/* Chest highlight */}
          <ellipse cx={30} cy={45} rx={5} ry={6.5} fill={RED} />
          {/* Head & crest */}
          <circle cx={30} cy={24} r={7.5} fill={GREEN} />
          <path d="M26 17 L30 11 L34 17" fill={RED} />
          {/* Beak & eye */}
          <polygon points="36,23 44,25 36,27" fill={GOLD} />
          <circle cx={32.5} cy={23} r={1.6} fill="#fcfaf2" />
          <circle cx={33} cy={23} r={0.8} fill={INK} />
        </g>
      );
    case '2':
      return (
        <g>
          <BambooStick cx={30} cy={25} h={26} w={7.5} color={BLUE} />
          <BambooStick cx={30} cy={59} h={26} w={7.5} color={GREEN} />
        </g>
      );
    case '3':
      return (
        <g>
          <BambooStick cx={30} cy={24} h={24} w={7} color={BLUE} />
          <BambooStick cx={19} cy={58} h={24} w={7} color={GREEN} />
          <BambooStick cx={41} cy={58} h={24} w={7} color={GREEN} />
        </g>
      );
    case '4':
      return (
        <g>
          <BambooStick cx={20} cy={25} h={24} w={7} color={BLUE} />
          <BambooStick cx={40} cy={25} h={24} w={7} color={GREEN} />
          <BambooStick cx={20} cy={59} h={24} w={7} color={GREEN} />
          <BambooStick cx={40} cy={59} h={24} w={7} color={BLUE} />
        </g>
      );
    case '5':
      return (
        <g>
          <BambooStick cx={16} cy={24} h={22} w={6.5} color={GREEN} />
          <BambooStick cx={44} cy={24} h={22} w={6.5} color={BLUE} />
          <BambooStick cx={30} cy={42} h={22} w={6.5} color={RED} />
          <BambooStick cx={16} cy={60} h={22} w={6.5} color={BLUE} />
          <BambooStick cx={44} cy={60} h={22} w={6.5} color={GREEN} />
        </g>
      );
    case '6':
      return (
        <g>
          {[16, 30, 44].map((x) => (
            <g key={x}>
              <BambooStick cx={x} cy={25} h={24} w={6.4} color={GREEN} />
              <BambooStick cx={x} cy={59} h={24} w={6.4} color={BLUE} />
            </g>
          ))}
        </g>
      );
    case '7':
      return (
        <g>
          <BambooStick cx={30} cy={17} h={18} w={6} color={RED} />
          {[16, 30, 44].map((x) => (
            <g key={x}>
              <BambooStick cx={x} cy={42} h={19} w={6} color={x === 30 ? BLUE : GREEN} />
              <BambooStick cx={x} cy={66} h={19} w={6} color={x === 30 ? BLUE : GREEN} />
            </g>
          ))}
        </g>
      );
    case '8':
      return (
        <g>
          {/* Classic M/W 8-Bamboo pattern */}
          <BambooStick cx={14} cy={24} h={23} w={6} color={GREEN} />
          <BambooStick cx={24} cy={25} h={21} w={5.6} color={GREEN} rotate={-22} />
          <BambooStick cx={36} cy={25} h={21} w={5.6} color={GREEN} rotate={22} />
          <BambooStick cx={46} cy={24} h={23} w={6} color={GREEN} />
          <BambooStick cx={14} cy={60} h={23} w={6} color={BLUE} />
          <BambooStick cx={24} cy={59} h={21} w={5.6} color={BLUE} rotate={22} />
          <BambooStick cx={36} cy={59} h={21} w={5.6} color={BLUE} rotate={-22} />
          <BambooStick cx={46} cy={60} h={23} w={6} color={BLUE} />
        </g>
      );
    case '9':
      return (
        <g>
          {[18, 42, 66].map((y) => (
            <g key={y}>
              <BambooStick cx={16} cy={y} h={18} w={6} color={GREEN} />
              <BambooStick cx={30} cy={y} h={18} w={6} color={RED} />
              <BambooStick cx={44} cy={y} h={18} w={6} color={BLUE} />
            </g>
          ))}
        </g>
      );
    default:
      return null;
  }
}

function renderCharacters(value: string) {
  return (
    <g>
      <text x={8} y={14} fontSize={10} fontWeight={700} fill="#6b7280" fontFamily="system-ui, sans-serif">
        {value}
      </text>
      <text
        x={30}
        y={36}
        textAnchor="middle"
        fontSize={27}
        fontWeight={800}
        fill={INK}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        {CHAR_NUMERALS[value] ?? value}
      </text>
      <text
        x={30}
        y={69}
        textAnchor="middle"
        fontSize={29}
        fontWeight={800}
        fill={RED}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        萬
      </text>
    </g>
  );
}

function renderWinds(value: string) {
  return (
    <g>
      <text x={8} y={14} fontSize={10} fontWeight={700} fill={BLUE} fontFamily="system-ui, sans-serif">
        {value}
      </text>
      <text
        x={30}
        y={56}
        textAnchor="middle"
        fontSize={38}
        fontWeight={800}
        fill={INK}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        {WIND_CHARS[value] ?? value}
      </text>
    </g>
  );
}

function renderDragons(value: string) {
  if (value === 'R') {
    return (
      <text
        x={30}
        y={57}
        textAnchor="middle"
        fontSize={40}
        fontWeight={800}
        fill={RED}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        中
      </text>
    );
  }
  if (value === 'G') {
    return (
      <text
        x={30}
        y={56}
        textAnchor="middle"
        fontSize={37}
        fontWeight={800}
        fill={GREEN}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        發
      </text>
    );
  }
  // White Dragon (Baak Baan) — classic ornate blue frame
  return (
    <g>
      <rect x={11} y={13} width={38} height={58} rx={4} fill="none" stroke={BLUE} strokeWidth={3.2} />
      <rect x={15.5} y={17.5} width={29} height={49} rx={2} fill="none" stroke={BLUE} strokeWidth={1.2} strokeDasharray="4 2" />
    </g>
  );
}

function renderFlowers(value: string) {
  const meta = FLOWER_META[value] ?? { num: '?', char: '花', color: RED, isSeason: false };
  return (
    <g>
      {/* Bold high-contrast corner number badge so 1-4 is easy to read even on mini tiles */}
      <rect x={5} y={5} width={22} height={22} rx={5} fill={meta.color} />
      <text
        x={16}
        y={22}
        textAnchor="middle"
        fontSize={18}
        fontWeight={900}
        fill="#ffffff"
        fontFamily="system-ui, sans-serif"
      >
        {meta.num}
      </text>
      {/* Subtle floral/seasonal emblem */}
      <circle cx={43} cy={17} r={8.5} fill={meta.isSeason ? '#e3f2fd' : '#fdecea'} stroke={meta.color} strokeWidth={1.6} />
      <circle cx={43} cy={17} r={3} fill={GOLD} />
      <text
        x={30}
        y={69}
        textAnchor="middle"
        fontSize={32}
        fontWeight={800}
        fill={meta.color}
        fontFamily="'Noto Serif TC', 'Songti SC', Georgia, serif"
      >
        {meta.char}
      </text>
    </g>
  );
}

export interface MahjongTileProps {
  tile: Tile;
  size?: 'hand' | 'discard' | 'mini';
  clickable?: boolean;
  highlighted?: boolean;
  selected?: boolean;
  goodFlower?: boolean;
  dropIndicator?: 'before' | 'after' | null;
  draggable?: boolean;
  dataTileId?: string;
  onDragStart?: (e: DragEvent) => void;
  onDragEnd?: (e: DragEvent) => void;
  onDragOver?: (e: DragEvent) => void;
  onDrop?: (e: DragEvent) => void;
  onTouchStart?: (e: TouchEvent) => void;
  onTouchMove?: (e: TouchEvent) => void;
  onTouchEnd?: (e: TouchEvent) => void;
  onClick?: () => void;
  title?: string;
}

export function MahjongTile({
  tile,
  size = 'hand',
  clickable = false,
  highlighted = false,
  selected = false,
  goodFlower = false,
  dropIndicator = null,
  draggable = false,
  dataTileId,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onClick,
  title,
}: MahjongTileProps) {
  const content = (
    <svg viewBox="0 0 60 84" className="mj-svg" aria-label={tile.label}>
      <rect x={1} y={1} width={58} height={82} rx={7} fill="#fcfaf2" stroke="#d5cbb6" strokeWidth={1.5} />
      {tile.suit === 'dots' && renderDots(tile.value)}
      {tile.suit === 'bamboo' && renderBamboo(tile.value)}
      {tile.suit === 'characters' && renderCharacters(tile.value)}
      {tile.suit === 'winds' && renderWinds(tile.value)}
      {tile.suit === 'dragons' && renderDragons(tile.value)}
      {tile.suit === 'flowers' && renderFlowers(tile.value)}
    </svg>
  );

  const dropClass =
    dropIndicator === 'before'
      ? 'mj-drop-before'
      : dropIndicator === 'after'
      ? 'mj-drop-after'
      : '';

  const className = `mj-tile mj-tile-${size} ${clickable ? 'mj-tile-clickable' : ''} ${
    highlighted ? 'mj-tile-drawn' : ''
  } ${selected ? 'mj-tile-selected' : ''} ${goodFlower ? 'mj-tile-good-flower' : ''} ${dropClass}`;

  if (onClick) {
    return (
      <button
        type="button"
        className={className}
        data-tile-id={dataTileId}
        disabled={!clickable}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onClick={onClick}
        title={title ?? tile.label}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={className}
      data-tile-id={dataTileId}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      title={title ?? tile.label}
    >
      {content}
    </div>
  );
}
