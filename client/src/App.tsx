import { useEffect, useMemo, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import type { ClaimActionType, HouseRules, RoomStateView } from '@hk-mahjong/shared';

const WIND_LABELS: Record<string, string> = {
  E: 'East 东',
  S: 'South 南',
  W: 'West 西',
  N: 'North 北',
};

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

  useEffect(() => {
    const s = io();
    setSocket(s);

    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    s.on('room_state', (state: RoomStateView) => {
      setRoomState(state);
      setError(null);
      const url = new URL(window.location.href);
      url.searchParams.set('room', state.roomCode);
      window.history.replaceState({}, '', url.toString());
    });

    return () => {
      s.disconnect();
    };
  }, []);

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
    socket?.emit('submit_claim', { action, chowHandTileIds });
  };

  const handleUpdateRules = (patch: Partial<HouseRules>) => {
    socket?.emit('update_rules', patch);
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

  const me = roomState.players.find((p) => p.playerId === roomState.myPlayerId);
  const isHost = roomState.hostPlayerId === roomState.myPlayerId;
  const isMyTurn = me !== undefined && roomState.turnSeatIndex === me.seatIndex;
  const activePlayer = roomState.players.find((p) => p.seatIndex === roomState.turnSeatIndex);

  // 2) Lobby screen: Wait for players & share invite link
  if (roomState.phase === 'lobby') {
    const inviteUrl = `${window.location.origin}/?room=${roomState.roomCode}`;
    return (
      <div className="page">
        <div className="card">
          <h1>Room {roomState.roomCode}</h1>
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

            <label className="rule-check">
              <input
                type="checkbox"
                checked={roomState.rules.allowSevenPairs}
                disabled={!isHost}
                onChange={(e) => handleUpdateRules({ allowSevenPairs: e.target.checked })}
              />
              <span>Allow Seven Pairs (4 Faan)</span>
            </label>

            <label className="rule-check">
              <input
                type="checkbox"
                checked={roomState.rules.allowThirteenOrphans}
                disabled={!isHost}
                onChange={(e) => handleUpdateRules({ allowThirteenOrphans: e.target.checked })}
              />
              <span>Allow 13 Orphans (Limit)</span>
            </label>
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
                      <div key={tile.id} className="tile tile-discard">
                        <span className="tile-symbol">{tile.symbol}</span>
                        <span className="tile-label">{tile.label}</span>
                      </div>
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
                          <span key={t.id} className="mini-tile" title={t.label}>
                            {t.symbol}
                          </span>
                        ))}
                      </span>
                    ))}
                  </div>
                </div>
              )}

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
            </>
          )}

          {isHost ? (
            <button className="btn-primary" onClick={() => socket?.emit('start_game')}>
              Deal Next Round
            </button>
          ) : (
            <p className="subtitle">Waiting for host to deal the next round...</p>
          )}
        </div>
      </div>
    );
  }

  // 4) Table screen: Live game with Flowers, Melds, and Claim Window
  const claim = roomState.myClaimOptions;

  return (
    <div className="table-page">
      <header className="table-header">
        <div>
          <strong>Room {roomState.roomCode}</strong> &bull; {WIND_LABELS[roomState.roundWind]} Round &bull; Wall: {roomState.wallRemaining} tiles left
          {roomState.lastEvent && <span className="last-event"> &bull; {roomState.lastEvent}</span>}
        </div>
        <div className="turn-banner">
          {roomState.turnPhase === 'claim' ? (
            <strong>
              {claim ? 'Claim window — choose an action!' : 'Waiting for claim responses...'}
            </strong>
          ) : isMyTurn ? (
            <strong>
              Your Turn — {roomState.turnPhase === 'draw' ? 'Draw a tile' : 'Click a tile to discard'}
            </strong>
          ) : (
            <span>
              Waiting for {activePlayer?.name ?? '...'} ({roomState.turnPhase})
            </span>
          )}
        </div>
      </header>

      <section className="seats-bar">
        {roomState.players.map((p) => {
          const active = p.seatIndex === roomState.turnSeatIndex && roomState.turnPhase !== 'claim';
          return (
            <div key={p.playerId} className={`seat-pill ${active ? 'seat-active' : ''}`}>
              <div className="seat-wind">
                {WIND_LABELS[p.seatWind]}
                {p.seatIndex === roomState.dealerSeatIndex ? ' • Dealer' : ''}
              </div>
              <div className="seat-name">
                {p.name}
                {p.playerId === roomState.myPlayerId ? ' (You)' : ''}
              </div>
              <div className="seat-meta">
                {p.handCount} tiles &bull; {p.connected ? '🟢' : '🔴'}
              </div>

              {p.flowers.length > 0 && (
                <div className="seat-extras">
                  <span className="extras-label">Flowers:</span>
                  {p.flowers.map((f) => (
                    <span key={f.id} className="mini-tile" title={f.label}>
                      {f.symbol}
                    </span>
                  ))}
                </div>
              )}

              {p.melds.length > 0 && (
                <div className="seat-extras">
                  <span className="extras-label">Melds:</span>
                  {p.melds.map((m, idx) => (
                    <span key={idx} className="meld-group" title={m.type.toUpperCase()}>
                      {m.tiles.map((t) => (
                        <span key={t.id} className="mini-tile" title={t.label}>
                          {t.symbol}
                        </span>
                      ))}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </section>

      {claim && (
        <section className="claim-bar">
          <div className="claim-info">
            <span className="claim-tile-preview">{claim.discardTile.symbol}</span>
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
              <button className="btn-secondary" onClick={() => handleClaim('pass')}>
                Pass
              </button>
            </div>
          )}
        </section>
      )}

      <main className="discard-pond">
        <h3>Discard Pond ({roomState.discards.length})</h3>
        {roomState.discards.length === 0 ? (
          <p className="muted">No discards yet.</p>
        ) : (
          <div className="tile-grid">
            {roomState.discards.map((d, idx) => (
              <div
                key={`${d.tile.id}-${idx}`}
                className="tile tile-discard"
                title={`${d.tile.label} by ${d.playerName}`}
              >
                <span className="tile-symbol">{d.tile.symbol}</span>
                <span className="tile-label">{d.tile.label}</span>
              </div>
            ))}
          </div>
        )}
      </main>

      <footer className="hand-area">
        <div className="hand-controls">
          <h3>Your Hand ({roomState.myHand.length}) — Auto-Sorted</h3>
          <div className="hand-actions">
            {roomState.selfDrawWinPreview && (
              <button className="btn-claim btn-win" onClick={() => socket?.emit('declare_win')}>
                Win! Self-Draw ({roomState.selfDrawWinPreview.cappedFaan} Faan)
              </button>
            )}
            {isMyTurn && roomState.turnPhase === 'draw' && (
              <button className="btn-primary" onClick={() => socket?.emit('draw_tile')}>
                Draw Tile
              </button>
            )}
          </div>
        </div>

        <div className="hand-tiles">
          {roomState.myHand.map((tile) => {
            const canDiscard = isMyTurn && roomState.turnPhase === 'discard';
            return (
              <button
                key={tile.id}
                className={`tile tile-hand ${canDiscard ? 'tile-clickable' : ''}`}
                disabled={!canDiscard}
                onClick={() => socket?.emit('discard_tile', { tileId: tile.id })}
                title={canDiscard ? `Discard ${tile.label}` : tile.label}
              >
                <span className="tile-symbol">{tile.symbol}</span>
                <span className="tile-label">{tile.label}</span>
              </button>
            );
          })}
        </div>
      </footer>
    </div>
  );
}
