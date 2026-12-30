# HK Mahjong (Online 4-Player)

A 4-player online Hong Kong Old Style (HKOS) Mahjong web app you can play with family by sharing a room link.

## Architecture

```text
hk-mahjong/
├── shared/   # TypeScript types shared between server and client
├── server/   # Node.js + Express + Socket.io authoritative game server
└── client/   # React + TypeScript + Vite web frontend
```

## Getting Started

```bash
npm install
npm run dev
```

Then open `http://localhost:5173` in your browser. Create a room and copy the shareable link into a second (or 3rd/4th) browser tab to test multiplayer locally.

## Roadmap

- **Stage 1**: Lobby, shareable room links, reconnection, and live draw/discard loop
- **Stage 2**: Flower tiles and turn interrupts (Chow, Pong, Kong) with claim priority
- **Stage 3**: Win detection (Sik Wu) and Hong Kong Faan scoring + round rotation
- **Stage 4**: Family-play polish (sorting, bots, mobile layout, sounds)
