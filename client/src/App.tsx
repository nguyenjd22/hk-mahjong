import { useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import type { ClaimActionType, HouseRules, RoomStateView, Tile, WindValue } from '@hk-mahjong/shared';
import { MahjongTile } from './components/MahjongTile';

const WIND_LABELS: Record<string, string> = {
  E: '東 East',
  S: '南 South',
  W: '西 West',
  N: '北 North',
};

const WIND_FLOWER_NUM: Record<string, number> = {
  E: 1,
  S: 2,
  W: 3,
  N: 4,
};

function isGoodFlower(flower: Tile, seatWind: WindValue | undefined, allFlowers: Tile[]): boolean {
  if (!seatWind) return false;
  const seatNum = WIND_FLOWER_NUM[seatWind];
  if (flower.value === `F${seatNum}` || flower.value === `S${seatNum}`) return true;

  const vals = new Set(allFlowers.map((f) => f.value));
  if (flower.value.startsWith('F') && ['F1', 'F2', 'F3', 'F4'].every((v) => vals.has(v))) {
    return true;
  }
  if (flower.value.startsWith('S') && ['S1', 'S2', 'S3', 'S4'].every((v) => vals.has(v))) {
    return true;
  }
  return false;
}

/**
 * Gives each browser tab a stable playerId that survives page refreshes,
 * while letting you open 2-4 tabs on the same computer as distinct players.
 */
function getTabPlayerId(): string {
  const key = 'hk_mahjong_player_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
  }
  return id;
}

function getRoomCodeFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return (params.get('room') || '').toUpperCase();
}

export function App() {
  const playerId = useMemo(() => getTabPlayerId(), []);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [name, setName] = useState('');
  const [roomCodeInput, setRoomCodeInput] = useState(() => getRoomCodeFromUrl());
  const [roomState, setRoomState] = useState<RoomStateView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** Custom visual order of tile IDs in your hand; null means canonical Auto-Sort order */
  const [customHandOrder, setCustomHandOrder] = useState<string[] | null>(null);
  /** Tile selected for tap-to-move reordering (only allowed when it is NOT your turn) */
  const [selectedMoveTileId, setSelectedMoveTileId] = useState<string | null>(null);
  const [draggedTileId, setDraggedTileId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    tileId: string;
    side: 'before' | 'after';
  } | null>(null);
  const [bufferCountdownMs, setBufferCountdownMs] = useState(0);
  const isTouchDevice = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches,
    []
  );

  // Track the room this tab is currently in so Socket.io reconnects auto-rejoin seamlessly
  const activeRoomRef = useRef<{ roomCode: string; name: string } | null>(null);

  useEffect(() => {
    const savedRaw = sessionStorage.getItem('hk_mahjong_active_room');
    const urlRoom = getRoomCodeFromUrl();
    if (savedRaw && urlRoom) {
      try {
        const parsed = JSON.parse(savedRaw) as { roomCode: string; name: string };
        if (parsed.roomCode === urlRoom) {
          activeRoomRef.current = parsed;
        }
      } catch {
        sessionStorage.removeItem('hk_mahjong_active_room');
      }
    }

    const s = io();
    setSocket(s);

    s.on('connect', () => {
      setConnected(true);
      const active = activeRoomRef.current;
      if (active) {
        s.emit(
          'join_room',
          { roomCode: active.roomCode, playerId, name: active.name },
          (res: { ok: boolean; error?: string }) => {
            if (!res.ok) {
              activeRoomRef.current = null;
              sessionStorage.removeItem('hk_mahjong_active_room');
              setRoomState(null);
              setError(res.error || 'Previous room is no longer available.');
            }
          }
        );
      }
    });

    s.on('disconnect', () => setConnected(false));

    s.on('room_state', (state: RoomStateView) => {
      setRoomState(state);
      setError(null);
      if (state.phase !== 'playing') {
        setCustomHandOrder(null);
        setSelectedMoveTileId(null);
      }
      const meInRoom = state.players.find((p) => p.playerId === state.myPlayerId);
      const active = { roomCode: state.roomCode, name: meInRoom?.name ?? '' };
      activeRoomRef.current = active;
      sessionStorage.setItem('hk_mahjong_active_room', JSON.stringify(active));

      const url = new URL(window.location.href);
      url.searchParams.set('room', state.roomCode);
      window.history.replaceState({}, '', url.toString());
    });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !s.connected) {
        s.connect();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      s.disconnect();
    };
  }, [playerId]);

  const handleCreateRoom = () => {
    if (!socket) return;
    setError(null);
    socket.emit(
      'create_room',
      { playerId, name },
      (res: { ok: boolean; roomCode?: string; error?: string }) => {
        if (!res.ok) setError(res.error || 'Failed to create room.');
      }
    );
  };

  const handleJoinRoom = () => {
    if (!socket || !roomCodeInput.trim()) return;
    setError(null);
    socket.emit(
      'join_room',
      { roomCode: roomCodeInput, playerId, name },
      (res: { ok: boolean; error?: string }) => {
        if (!res.ok) setError(res.error || 'Failed to join room.');
      }
    );
  };

  const handleCopyLink = async () => {
    if (!roomState) return;
    const inviteUrl = `${window.location.origin}/?room=${roomState.roomCode}`;
    await navigator.clipboard.writeText(inviteUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleClaim = (action: ClaimActionType, chowHandTileIds?: [string, string]) => {
    if (action !== 'win' && roomState?.myClaimOptions?.canWin) {
      const faan = roomState.myClaimOptions.winPreview?.cappedFaan ?? 0;
      const ok = window.confirm(
        `You can WIN right now (${faan} Faan)! Are you sure you want to ${action.toUpperCase()} instead?`
      );
      if (!ok) return;
    }
    socket?.emit('submit_claim', { action, chowHandTileIds });
  };

  const handleDiscard = (tileId: string, tileLabel: string) => {
    if (roomState?.selfDrawWinPreview) {
      const faan = roomState.selfDrawWinPreview.cappedFaan;
      const ok = window.confirm(
        `You can WIN by Self-Draw right now (${faan} Faan)! Are you sure you want to discard ${tileLabel} instead?`
      );
      if (!ok) return;
    }
    socket?.emit('discard_tile', { tileId });
  };

  const handleUpdateRules = (patch: Partial<HouseRules>) => {
    socket?.emit('update_rules', patch);
  };

  const handleLeaveRoom = () => {
    if (roomState?.phase === 'playing') {
      const ok = window.confirm('Leave this game and return to the home screen?');
      if (!ok) return;
    }
    socket?.emit('leave_room');
    activeRoomRef.current = null;
    sessionStorage.removeItem('hk_mahjong_active_room');
    setRoomState(null);
    setRoomCodeInput('');
    setError(null);
    window.history.replaceState({}, '', window.location.pathname);
  };

  const me = roomState?.players.find((p) => p.playerId === roomState.myPlayerId);
  const isMyTurnNow =
    roomState?.phase === 'playing' &&
    me !== undefined &&
    roomState.turnSeatIndex === me.seatIndex;

  // Smooth client-side countdown synced from server's bufferRemainingMs
  useEffect(() => {
    const ms = roomState?.bufferRemainingMs ?? 0;
    if (ms <= 0 || (roomState?.bufferPausedBy.length ?? 0) > 0) {
      setBufferCountdownMs(0);
      return;
    }
    const deadline = Date.now() + ms;
    setBufferCountdownMs(ms);
    const id = window.setInterval(() => {
      const left = Math.max(0, deadline - Date.now());
      setBufferCountdownMs(left);
      if (left <= 0) window.clearInterval(id);
    }, 150);
    return () => window.clearInterval(id);
  }, [roomState]);

  // Clear any in-progress reorder selection as soon as it becomes your turn
  useEffect(() => {
    if (isMyTurnNow) {
      setSelectedMoveTileId(null);
      setDraggedTileId(null);
      setDropTarget(null);
    }
  }, [isMyTurnNow]);

  // Display hand in custom order if user rearranged tiles, appending newly drawn tiles at the right
  const displayedHand = useMemo(() => {
    if (!roomState) return [];
    if (!customHandOrder) return roomState.myHand;

    const byId = new Map(roomState.myHand.map((t) => [t.id, t]));
    const ordered: Tile[] = [];
    const seen = new Set<string>();

    for (const id of customHandOrder) {
      const tile = byId.get(id);
      if (tile) {
        ordered.push(tile);
        seen.add(id);
      }
    }
    for (const tile of roomState.myHand) {
      if (!seen.has(tile.id)) {
        ordered.push(tile);
      }
    }
    return ordered;
  }, [roomState, customHandOrder]);

  const moveTileToTarget = (
    fromId: string,
    toId: string,
    side: 'before' | 'after' = 'before'
  ) => {
    if (fromId === toId) return;
    const ids = displayedHand.map((t) => t.id);
    const fromIdx = ids.indexOf(fromId);
    if (fromIdx === -1) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    const targetIdx = next.indexOf(toId);
    if (targetIdx === -1) return;
    const insertIdx = side === 'after' ? targetIdx + 1 : targetIdx;
    next.splice(insertIdx, 0, moved);
    setCustomHandOrder(next);
  };

  // 1) Home screen: Create or Join a room
  if (!roomState) {
    return (
      <div className="page">
        <div className="card">
          <h1>🀄 HK Mahjong</h1>
          <p className="subtitle">
            HK Old Style &bull; Server:{' '}
            <span className={connected ? 'status-ok' : 'status-bad'}>
              {connected ? 'Connected' : 'Disconnected'}
            </span>
          </p>

          <label className="field">
            <span>Your Name</span>
            <input
              type="text"
              placeholder="e.g. Alex"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <div className="actions-row">
            <button className="btn-primary" onClick={handleCreateRoom} disabled={!connected}>
              Create New Room
            </button>
          </div>

          <div className="divider">or join an existing room</div>

          <div className="join-row">
            <input
              type="text"
              placeholder="Room Code (e.g. K7M2)"
              value={roomCodeInput}
              onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
              maxLength={4}
            />
            <button
              className="btn-secondary"
              onClick={handleJoinRoom}
              disabled={!connected || !roomCodeInput.trim()}
            >
              Join Room
            </button>
          </div>

          {error && <p className="error">{error}</p>}
        </div>
      </div>
    );
  }

  const isHost = roomState.hostPlayerId === roomState.myPlayerId;
  const isMyTurn = me !== undefined && roomState.turnSeatIndex === me.seatIndex;
  const activePlayer = roomState.players.find((p) => p.seatIndex === roomState.turnSeatIndex);

  // 2) Lobby screen: Wait for players & share invite link
  if (roomState.phase === 'lobby') {
    const inviteUrl = `${window.location.origin}/?room=${roomState.roomCode}`;
    return (
      <div className="page">
        <div className="card">
          <div className="card-header-row">
            <h1>Room {roomState.roomCode}</h1>
            <button className="btn-leave" onClick={handleLeaveRoom}>
              Leave
            </button>
          </div>
          <p className="subtitle">Share this link with family (or open it in another tab to test):</p>

          <div className="invite-box">
            <code>{inviteUrl}</code>
            <button className="btn-secondary" onClick={handleCopyLink}>
              {copied ? 'Copied!' : 'Copy Link'}
            </button>
          </div>

          <h2>Players ({roomState.players.length}/4)</h2>
          <ul className="player-list">
            {roomState.players.map((p) => (
              <li key={p.playerId}>
                <span>
                  <strong>{WIND_LABELS[p.seatWind]}</strong> — {p.name}
                  {p.playerId === roomState.myPlayerId ? ' (You)' : ''}
                </span>
                <span className={p.connected ? 'status-ok' : 'status-bad'}>
                  {p.connected ? 'Online' : 'Offline'}
                </span>
              </li>
            ))}
          </ul>

          <div className="rules-box">
            <h3>House Rules {!isHost && <span className="muted">(Host controls)</span>}</h3>

            <div className="rule-row">
              <span>Min Faan to Win</span>
              <div className="rule-toggle">
                <button
                  className={roomState.rules.minFaan === 0 ? 'pill-active' : 'pill'}
                  disabled={!isHost}
                  onClick={() => handleUpdateRules({ minFaan: 0 })}
                >
                  0 (Any)
                </button>
                <button
                  className={roomState.rules.minFaan === 1 ? 'pill-active' : 'pill'}
                  disabled={!isHost}
                  onClick={() => handleUpdateRules({ minFaan: 1 })}
                >
                  1 Faan
                </button>
                <button
                  className={roomState.rules.minFaan === 3 ? 'pill-active' : 'pill'}
                  disabled={!isHost}
                  onClick={() => handleUpdateRules({ minFaan: 3 })}
                >
                  3 Faan
                </button>
              </div>
            </div>

            <div className="rule-row">
              <span>Max Faan Cap</span>
              <div className="rule-toggle">
                <button
                  className={roomState.rules.maxFaan === 8 ? 'pill-active' : 'pill'}
                  disabled={!isHost}
                  onClick={() => handleUpdateRules({ maxFaan: 8 })}
                >
                  8 Faan
                </button>
                <button
                  className={roomState.rules.maxFaan === 10 ? 'pill-active' : 'pill'}
                  disabled={!isHost}
                  onClick={() => handleUpdateRules({ maxFaan: 10 })}
                >
                  10 Faan
                </button>
              </div>
            </div>

            <div className="rule-row">
              <span>Draw Buffer</span>
              <div className="rule-toggle">
                {[0, 2, 3, 5].map((sec) => (
                  <button
                    key={sec}
                    className={roomState.rules.discardBufferSeconds === sec ? 'pill-active' : 'pill'}
                    disabled={!isHost}
                    onClick={() => handleUpdateRules({ discardBufferSeconds: sec })}
                  >
                    {sec === 0 ? 'Off' : `${sec}s`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {isHost ? (
            <button
              className="btn-primary"
              disabled={roomState.players.length < 2}
              onClick={() => socket?.emit('start_game')}
            >
              {roomState.players.length < 2
                ? 'Waiting for at least 2 players...'
                : `Start Game (${roomState.players.length} Players)`}
            </button>
          ) : (
            <p className="subtitle">Waiting for host to start the game...</p>
          )}
        </div>
      </div>
    );
  }

  // 3) Round Over screen: Show winning hand + Faan breakdown
  if (roomState.phase === 'round_over' && roomState.roundResult) {
    const res = roomState.roundResult;
    return (
      <div className="page">
        <div className="card card-wide">
          {res.type === 'draw' ? (
            <>
              <h1>Draw Round (Lau Guk)</h1>
              <p className="subtitle">The wall ran out of tiles with no winner.</p>
            </>
          ) : (
            <>
              <h1>🏆 {res.winnerName} Wins!</h1>
              <p className="subtitle">
                {res.winType === 'self_draw'
                  ? 'Self-Draw (Ji Mo)'
                  : `Won off ${res.discarderName}'s ${res.winningTile?.label ?? ''}`}{' '}
                &bull; <strong>{res.score?.cappedFaan} Faan</strong>
                {res.score && res.score.totalFaan > res.score.cappedFaan
                  ? ` (capped from ${res.score.totalFaan})`
                  : ''}
              </p>

              {res.winningHand && (
                <div className="win-section">
                  <h3>Winning Hand</h3>
                  <div className="hand-tiles">
                    {res.winningHand.map((tile) => (
                      <MahjongTile key={tile.id} tile={tile} size="discard" />
                    ))}
                  </div>
                </div>
              )}

              {res.winningMelds && res.winningMelds.length > 0 && (
                <div className="win-section">
                  <h3>Exposed Melds</h3>
                  <div className="seat-extras">
                    {res.winningMelds.map((m, idx) => (
                      <span key={idx} className="meld-group">
                        {m.tiles.map((t) => (
                          <MahjongTile key={t.id} tile={t} size="mini" />
                        ))}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="win-section">
                <h3>
                  Flowers ({res.winningFlowers?.length ?? 0})
                </h3>
                {res.winningFlowers && res.winningFlowers.length > 0 ? (
                  <div className="seat-extras">
                    {res.winningFlowers.map((f) => {
                      const winner = roomState.players.find((p) => p.playerId === res.winnerPlayerId);
                      return (
                        <MahjongTile
                          key={f.id}
                          tile={f}
                          size="mini"
                          goodFlower={isGoodFlower(f, winner?.seatWind, res.winningFlowers!)}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <p className="muted">None (No Flowers +1 Faan)</p>
                )}
              </div>

              {res.score && (
                <div className="win-section">
                  <h3>Faan Breakdown</h3>
                  <ul className="faan-list">
                    {res.score.breakdown.map((item, idx) => (
                      <li key={idx}>
                        <span>{item.name}</span>
                        <strong>+{item.faan} Faan</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {res.payouts && res.payouts.length > 0 && (
                <div className="win-section">
                  <h3>Payouts</h3>
                  <ul className="faan-list">
                    {res.payouts.map((p) => (
                      <li key={p.playerId}>
                        <span>{p.name}</span>
                        <span>
                          <strong className={p.delta >= 0 ? 'payout-pos' : 'payout-neg'}>
                            {p.delta >= 0 ? `+$${p.delta}` : `-$${Math.abs(p.delta)}`}
                          </strong>{' '}
                          <span className="muted">(${p.newBalance})</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          <div className="round-over-actions">
            {isHost ? (
              <button className="btn-primary" onClick={() => socket?.emit('start_game')}>
                Deal Next Round
              </button>
            ) : (
              <p className="subtitle">Waiting for host to deal the next round...</p>
            )}
            <button className="btn-leave" onClick={handleLeaveRoom}>
              Leave Room
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 4) Table screen: Live game with Flowers, Melds, and Claim Window
  const claim = roomState.myClaimOptions;
  // Hide claim pauses from non-claiming players by advancing the visual turn highlight smoothly
  const displayTurnSeatIndex =
    roomState.turnPhase === 'claim'
      ? (roomState.turnSeatIndex + 1) % roomState.players.length
      : roomState.turnSeatIndex;
  const displayActivePlayer = roomState.players.find(
    (p) => p.seatIndex === displayTurnSeatIndex
  );
  const isMyVisualTurn = me !== undefined && displayTurnSeatIndex === me.seatIndex;

  return (
    <div className="table-page">
      {!connected && (
        <div className="reconnect-banner">
          ⚠️ Connection lost — reconnecting automatically...
        </div>
      )}
      <header className="table-header">
        <div className="hud-badges">
          <span className="hud-pill hud-round">
            {WIND_LABELS[roomState.roundWind]} Round &bull; #{roomState.roundNumber}
          </span>
          <span className={`hud-pill hud-wall ${roomState.wallRemaining <= 16 ? 'hud-wall-low' : ''}`}>
            🧱 {roomState.wallRemaining} Tiles Left
          </span>
          <span className="hud-pill hud-room">Room {roomState.roomCode}</span>
          <button className="btn-leave" onClick={handleLeaveRoom}>
            Leave
          </button>
        </div>
        <div className="turn-banner">
          {claim ? (
            <strong>Claim available — choose an action!</strong>
          ) : roomState.turnPhase === 'claim' ? (
            isMyVisualTurn ? (
              <strong>Your Turn — Draw a tile</strong>
            ) : (
              <span>Waiting for {displayActivePlayer?.name ?? '...'} (draw)</span>
            )
          ) : isMyTurn ? (
            <strong>
              Your Turn —{' '}
              {roomState.turnPhase === 'draw'
                ? 'Draw a tile'
                : roomState.turnPhase === 'replacement_draw'
                ? 'Flower! Draw from back wall (Bou Fa)'
                : 'Click a tile to discard'}
            </strong>
          ) : (
            <span>
              Waiting for {activePlayer?.name ?? '...'} (
              {roomState.turnPhase === 'replacement_draw' ? 'Bou Fa' : roomState.turnPhase})
            </span>
          )}
        </div>
      </header>
      {roomState.lastEvent && <div className="event-strip">{roomState.lastEvent}</div>}
      {roomState.bufferPausedBy.length > 0 && (
        <div className="wait-banner">
          ⏸ <strong>{roomState.bufferPausedBy.join(', ')}</strong> called Wait — timer paused while
          deciding...
        </div>
      )}

      <section className="seats-bar">
        {roomState.players
          .filter((p) => p.playerId !== roomState.myPlayerId)
          .map((p) => {
            const active = p.seatIndex === displayTurnSeatIndex;
            return (
              <div key={p.playerId} className={`seat-pill ${active ? 'seat-active' : ''}`}>
                <div className="seat-top-row">
                  <span className="wind-badge">
                    {WIND_LABELS[p.seatWind]} (#{WIND_FLOWER_NUM[p.seatWind]})
                  </span>
                  {p.seatIndex === roomState.dealerSeatIndex && (
                    <span className="dealer-badge">DEALER</span>
                  )}
                </div>
                <div className="seat-name">{p.name}</div>
                <div className="seat-stats">
                  <span className="money-badge">${p.money}</span>
                  <span className="faan-badge">{p.visibleFaan} Faan</span>
                  <span className="seat-meta">
                    {p.handCount} tiles {p.connected ? '🟢' : '🔴'}
                  </span>
                </div>

                {p.flowers.length > 0 && (
                  <div className="seat-extras">
                    <span className="extras-label">Flowers:</span>
                    {p.flowers.map((f) => (
                      <MahjongTile
                        key={f.id}
                        tile={f}
                        size="mini"
                        goodFlower={isGoodFlower(f, p.seatWind, p.flowers)}
                      />
                    ))}
                  </div>
                )}

                {p.melds.length > 0 && (
                  <div className="seat-extras">
                    <span className="extras-label">Melds:</span>
                    {p.melds.map((m, idx) => (
                      <span key={idx} className="meld-group" title={m.type.toUpperCase()}>
                        {m.tiles.map((t) => (
                          <MahjongTile key={t.id} tile={t} size="mini" />
                        ))}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
      </section>

      <main className="discard-pond">
        <h3>Discard Pond ({roomState.discards.length})</h3>
        {roomState.discards.length === 0 ? (
          <p className="muted">No discards yet.</p>
        ) : (
          <div className="tile-grid">
            {roomState.discards.map((d, idx) => (
              <MahjongTile
                key={`${d.tile.id}-${idx}`}
                tile={d.tile}
                size="discard"
                title={`${d.tile.label} by ${d.playerName}`}
              />
            ))}
          </div>
        )}
      </main>

      {claim && (
        <section className="claim-bar">
          <div className="claim-info">
            <MahjongTile tile={claim.discardTile} size="discard" />
            <div>
              <strong>{claim.fromPlayerName}</strong> discarded{' '}
              <strong>{claim.discardTile.label}</strong>
            </div>
          </div>

          {claim.hasResponded ? (
            <div className="muted">Choice submitted — waiting for other players...</div>
          ) : (
            <div className="claim-buttons">
              {claim.canWin && (
                <button className="btn-claim btn-win" onClick={() => handleClaim('win')}>
                  Win! ({claim.winPreview?.cappedFaan ?? 0} Faan)
                </button>
              )}
              {claim.canKong && (
                <button className="btn-claim btn-kong" onClick={() => handleClaim('kong')}>
                  Kong!
                </button>
              )}
              {claim.canPong && (
                <button className="btn-claim btn-pong" onClick={() => handleClaim('pong')}>
                  Pong!
                </button>
              )}
              {claim.chowOptions.map((opt) => (
                <button
                  key={opt.handTileIds.join('+')}
                  className="btn-claim btn-chow"
                  onClick={() => handleClaim('chow', opt.handTileIds)}
                >
                  Chow ({opt.label})
                </button>
              ))}
              {!claim.hasWaited && bufferCountdownMs > 0 && (
                <button
                  className="btn-claim btn-wait"
                  onClick={() => socket?.emit('call_wait')}
                  title="Pause the countdown timer for everyone while you decide"
                >
                  ⏸ Wait
                </button>
              )}
              <button className="btn-secondary" onClick={() => handleClaim('pass')}>
                Pass
              </button>
            </div>
          )}
        </section>
      )}

      <footer className={`hand-area ${isMyVisualTurn ? 'hand-area-active' : ''}`}>
        <div className="hand-controls">
          <div className="my-seat-header">
            {me && (
              <>
                <span className="wind-badge my-wind-badge">
                  {WIND_LABELS[me.seatWind]} (#{WIND_FLOWER_NUM[me.seatWind]})
                </span>
                {me.seatIndex === roomState.dealerSeatIndex && (
                  <span className="dealer-badge">DEALER</span>
                )}
                <strong>{me.name} (You)</strong>
                <span className="money-badge">${me.money}</span>
                <span className="faan-badge">{me.visibleFaan} Faan</span>
                <span className="seat-meta">({roomState.myHand.length} in hand)</span>
              </>
            )}
          </div>

          <div className="hand-actions">
            {roomState.selfDrawWinPreview && (
              <button className="btn-claim btn-win" onClick={() => socket?.emit('declare_win')}>
                Win! Self-Draw ({roomState.selfDrawWinPreview.cappedFaan} Faan)
              </button>
            )}
            {roomState.selfKongOptions.map((opt) => (
              <button
                key={opt.tileKey}
                className="btn-claim btn-kong"
                onClick={() => socket?.emit('declare_self_kong', { tileKey: opt.tileKey })}
              >
                {opt.kind === 'concealed' ? 'Concealed Kong' : 'Kong'} ({opt.label})
              </button>
            ))}
            {isMyVisualTurn &&
              (roomState.turnPhase === 'draw' || roomState.turnPhase === 'claim') && (
                <button
                  className="btn-primary"
                  disabled={
                    bufferCountdownMs > 0 ||
                    roomState.bufferPausedBy.length > 0 ||
                    (roomState.turnPhase === 'claim' && !claim)
                  }
                  onClick={() => socket?.emit('draw_tile')}
                >
                  {roomState.bufferPausedBy.length > 0
                    ? 'Draw Tile (Paused)'
                    : bufferCountdownMs > 0
                    ? `Draw Tile (${Math.ceil(bufferCountdownMs / 1000)}s)`
                    : 'Draw Tile'}
                </button>
              )}
            {isMyTurn && roomState.turnPhase === 'replacement_draw' && (
              <button className="btn-bou-fa" onClick={() => socket?.emit('draw_tile')}>
                🌸 Draw from Back Wall (Bou Fa)
              </button>
            )}
            {isMyTurn && roomState.turnPhase === 'discard' && (
              <span className="discard-reminder">👆 Click a tile to discard</span>
            )}
            <button
              className={roomState.myAutoPass ? 'btn-autopass-on' : 'btn-secondary btn-sort'}
              onClick={() =>
                socket?.emit('set_auto_pass', { enabled: !roomState.myAutoPass })
              }
              title="Automatically pass Chow/Pong/Kong so you don't pause the table (never skips Win!)"
            >
              {roomState.myAutoPass ? '✓ Auto-Pass: ON' : 'Auto-Pass: OFF'}
            </button>
            <button
              className="btn-secondary btn-sort"
              onClick={() => {
                setCustomHandOrder(null);
                setSelectedMoveTileId(null);
              }}
              disabled={customHandOrder === null}
              title="Sort your hand back into canonical HK Mahjong order"
            >
              Auto-Sort
            </button>
          </div>
        </div>

        {!isMyTurn && roomState.turnPhase !== 'claim' && (
          <div className="reorder-hint">
            {selectedMoveTileId
              ? 'Tap another tile to move the selected tile there (or tap it again to cancel).'
              : 'Not your turn — drag or tap tiles to rearrange your hand.'}
          </div>
        )}

        {isMyTurn && roomState.turnPhase === 'replacement_draw' && roomState.lastDrawnFlower && (
          <div className="bou-fa-banner">
            <MahjongTile tile={roomState.lastDrawnFlower} size="mini" />
            <span>
              You drew <strong>{roomState.lastDrawnFlower.label}</strong>! Draw a replacement tile
              from the back of the wall (<strong>Bou Fa / 補花</strong>).
            </span>
          </div>
        )}

        {me && (me.flowers.length > 0 || me.melds.length > 0) && (
          <div className="my-exposed-bar">
            {me.flowers.length > 0 && (
              <div className="seat-extras">
                <span className="extras-label">Your Flowers:</span>
                {me.flowers.map((f) => (
                  <MahjongTile
                    key={f.id}
                    tile={f}
                    size="mini"
                    goodFlower={isGoodFlower(f, me.seatWind, me.flowers)}
                  />
                ))}
              </div>
            )}
            {me.melds.length > 0 && (
              <div className="seat-extras">
                <span className="extras-label">Your Melds:</span>
                {me.melds.map((m, idx) => (
                  <span key={idx} className="meld-group" title={m.type.toUpperCase()}>
                    {m.tiles.map((t) => (
                      <MahjongTile key={t.id} tile={t} size="mini" />
                    ))}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <div
          className="hand-tiles"
          onDragOver={(e) => {
            if (!isMyTurn && draggedTileId) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (!isMyTurn && draggedTileId && dropTarget) {
              moveTileToTarget(draggedTileId, dropTarget.tileId, dropTarget.side);
            }
            setDraggedTileId(null);
            setDropTarget(null);
            setSelectedMoveTileId(null);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropTarget(null);
            }
          }}
        >
          {displayedHand.map((tile) => {
            const canDiscard = isMyTurn && roomState.turnPhase === 'discard';
            const canReorder = !isMyTurn;
            const isDrawn = tile.id === roomState.myLastDrawnTileId;
            const isSelected = canReorder && tile.id === selectedMoveTileId;
            const dropIndicator =
              canReorder && dropTarget?.tileId === tile.id ? dropTarget.side : null;

            const handleTileClick = () => {
              if (canDiscard) {
                handleDiscard(tile.id, tile.label);
                return;
              }
              if (canReorder) {
                if (!selectedMoveTileId) {
                  setSelectedMoveTileId(tile.id);
                } else if (selectedMoveTileId === tile.id) {
                  setSelectedMoveTileId(null);
                } else {
                  moveTileToTarget(selectedMoveTileId, tile.id, 'before');
                  setSelectedMoveTileId(null);
                }
              }
            };

            return (
              <MahjongTile
                key={tile.id}
                tile={tile}
                size="hand"
                clickable={canDiscard || canReorder}
                highlighted={isDrawn}
                selected={isSelected}
                dropIndicator={dropIndicator}
                draggable={canReorder && !isTouchDevice}
                onDragStart={() => setDraggedTileId(tile.id)}
                onDragEnd={() => {
                  setDraggedTileId(null);
                  setDropTarget(null);
                }}
                onDragOver={(e) => {
                  if (!canReorder || !draggedTileId || draggedTileId === tile.id) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const side = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                  if (dropTarget?.tileId !== tile.id || dropTarget?.side !== side) {
                    setDropTarget({ tileId: tile.id, side });
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (canReorder && draggedTileId) {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const side = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                    moveTileToTarget(draggedTileId, tile.id, side);
                  }
                  setDraggedTileId(null);
                  setDropTarget(null);
                  setSelectedMoveTileId(null);
                }}
                onClick={handleTileClick}
                title={
                  canDiscard
                    ? isDrawn
                      ? `Newly drawn: ${tile.label} (click to discard)`
                      : `Discard ${tile.label}`
                    : canReorder
                    ? `Drag or tap to rearrange ${tile.label}`
                    : tile.label
                }
              />
            );
          })}
        </div>
      </footer>
    </div>
  );
}
