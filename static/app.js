// Chess Trainer — main app
import { Chess } from 'chess.js';

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const COLORS = {
  light: '#e8d5b7', dark: '#8a6b4f',
  light3d: 0xe8d5b7, dark3d: 0x8a6b4f,
  white: 0xf5f0e6, black: 0x2b2b2b,
  accent: 0xf0b429,
};

// ---------- state ----------
function newGameId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

const state = {
  game: new Chess(),
  gameId: newGameId(),
  viewIndex: 0,          // how many plies to show (0 = start)
  history: [],           // verbose move objects
  level: 2,              // difficulty 1-4
  orientation: 'w',      // board orientation
  engine: null,
  engineReady: false,
  engineBusy: false,
  lastEval: null,        // {cp, depth, move}
  lastBestMove: null,
  feedback: null,
  puzzleIndex: 0,
  puzzleSolved: false,
  puzzleAttempts: 0,
};
window.__state = state;

// ---------- routing ----------
function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'play';
  const page = hash.split('/')[0];
  $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.route === page));
  if (page === 'puzzles') renderPuzzles();
  if (page === 'learn') renderLearn();
  if (page === 'ratings') renderRatings();
}
window.addEventListener('hashchange', route);
window.addEventListener('load', async () => { initBoard(); initEngine(); initChat(); await Promise.all([loadGame(), initPuzzlesData()]); route(); updateRatingSummary(); flushCompletedGames(); setInterval(flushCompletedGames, 10000); });

// ---------- 2D board ----------
// Filled chess glyphs remain legible when recoloured for the white side.
const GLYPHS_WHITE = { p:'♟', r:'♜', n:'♞', b:'♝', q:'♛', k:'♚' };
const GLYPHS_BLACK = { p:'♟', r:'♜', n:'♞', b:'♝', q:'♛', k:'♚' };
let selectedSquare = null;
let demoMove = null;
let demoTimer = null;

function initBoard() {
  renderBoard();
}

function squareName(file, rank) {
  return String.fromCharCode(97 + file) + (rank + 1);
}

function currentDisplayedGame() {
  const g = new Chess();
  for (let i = 0; i < state.viewIndex; i++) {
    const mv = state.history[i];
    if (mv) g.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
  }
  return g;
}

function renderBoard() {
  const el = $('#board-2d');
  if (!el) return;
  const g = currentDisplayedGame();
  const board = g.board(); // board[row][col], row 0 = rank 8, col 0 = file a
  const flipped = state.orientation === 'b';
  const lastMove = state.viewIndex > 0 ? state.history[state.viewIndex - 1] : null;

  let hints = [];
  if (selectedSquare) {
    const from = squareName(selectedSquare.file, selectedSquare.rank);
    const moves = g.moves({ verbose: true });
    hints = moves.filter(m => m.from === from).map(m => m.to);
  }

  let html = '';
  for (let displayRow = 0; displayRow < 8; displayRow++) {
    for (let displayCol = 0; displayCol < 8; displayCol++) {
      // orientation 'w': white at bottom, top = rank 8 (row 0), left = file a (col 0)
      // orientation 'b': black at bottom, top = rank 1 (row 7), left = file h (col 7)
      const row = flipped ? 7 - displayRow : displayRow;
      const col = flipped ? 7 - displayCol : displayCol;
      const file = col;
      const rank = 7 - row;
      const light = (row + col) % 2 === 0;
      const cell = board[row][col];
      const sqName = squareName(file, rank);
      const isSelected = selectedSquare && selectedSquare.file === file && selectedSquare.rank === rank;
      const isLastMove = lastMove && (lastMove.from === sqName || lastMove.to === sqName);
      const isHint = hints.includes(sqName);
      const occupied = !!cell;

      let glyph = '';
      if (cell) {
        const isWhite = cell.color === 'w';
        const g2 = isWhite ? GLYPHS_WHITE[cell.type] : GLYPHS_BLACK[cell.type];
        glyph = `<span class="glyph ${isWhite ? 'white' : 'black'}">${g2}&#xfe0e;</span>`;
      }

      // coordinate labels on edge squares
      let coord = '';
      if (displayCol === 0) coord += `<span class="coord rank">${rank + 1}</span>`;
      if (displayRow === 7) coord += `<span class="coord file">${String.fromCharCode(97 + file)}</span>`;

      const classes = ['sq', light ? 'light' : 'dark'];
      if (demoMove?.from === sqName) classes.push('demo-from');
      if (demoMove?.to === sqName) classes.push('demo-to');
      if (isSelected) classes.push('sel');
      if (isLastMove) classes.push('last-move');
      if (isHint) classes.push('hint');
      if (isHint && occupied) classes.push('occupied');

      html += `<div class="${classes.join(' ')}" data-file="${file}" data-rank="${rank}">${glyph}${coord}</div>`;
    }
  }
  el.innerHTML = html;

  el.querySelectorAll('.sq').forEach(sq => {
    sq.addEventListener('click', () => {
      const file = parseInt(sq.dataset.file, 10);
      const rank = parseInt(sq.dataset.rank, 10);
      handleSquareClick(file, rank);
    });
  });
}

function handleSquareClick(file, rank) {
  const g = currentDisplayedGame();
  const sqName = squareName(file, rank);
  const board = g.board();
  const row = 7 - rank, col = file;
  const cell = board[row][col];

  if (selectedSquare) {
    const from = squareName(selectedSquare.file, selectedSquare.rank);
    if (from === sqName) { selectedSquare = null; renderBoard(); return; }
    const moved = attemptMove(from, sqName);
    if (moved) { selectedSquare = null; renderBoard(); return; }
    // failed move — if clicked a user piece, switch selection
    if (cell && cell.color === g.turn()) { selectedSquare = { file, rank }; renderBoard(); return; }
    selectedSquare = null; renderBoard(); return;
  }

  if (cell && cell.color === 'w' && g.turn() === 'w' && state.viewIndex === state.history.length) {
    selectedSquare = { file, rank };
    renderBoard();
  }
}

function attemptMove(from, to) {
  if (state.viewIndex !== state.history.length || state.game.turn() !== 'w') return false;
  const g = new Chess(currentFen());
  const moves = g.moves({ verbose: true });
  const match = moves.find(m => m.from === from && m.to === to);
  if (!match) {
    const promo = moves.find(m => m.from === from && m.to === to && m.promotion);
    if (promo) { makeMove(from, to, 'q'); return true; }
    return false;
  }
  const isPromo = match.flags && match.flags.includes('p');
  makeMove(from, to, isPromo ? 'q' : undefined);
  return true;
}

// ---------- engine ----------
function initEngine() {
  if (state.engine) return;
  try {
    state.engine = new Worker('/static/engine/stockfish-19-lite-single.js');
    state.engine.onmessage = (e) => handleEngineOutput(e.data);
    state.engine.postMessage('uci');
    state.engine.postMessage('isready');
    state.engineReady = true;
  } catch (err) {
    console.error('Engine init failed', err);
  }

}

let pendingBest = null;
let engineBusy = false;
let engineQueue = [];

function handleEngineOutput(line) {
  if (!line) return;
  if (line.startsWith('info')) {
    const mDepth = line.match(/depth (\d+)/);
    const mCp = line.match(/score cp (-?\d+)/);
    const mMate = line.match(/score mate (-?\d+)/);
    const mMulti = line.match(/multipv (\d+)/);
    if ((mCp || mMate) && (!mMulti || mMulti[1] === '1')) {
      let cp = null;
      if (mCp) cp = parseInt(mCp[1], 10);
      else if (mMate) cp = mMate[1].startsWith('-') ? -100000 : 100000;
      const pv = line.match(/\bpv\s+(.+)$/);
      state.lastEval = { depth: mDepth ? parseInt(mDepth[1], 10) : 0, cp, mate: mMate ? parseInt(mMate[1], 10) : null, pv: pv ? pv[1].trim().split(/\s+/) : [] };
    }
  }
  if (line.startsWith('bestmove')) {
    const parts = line.trim().split(/\s+/);
    const move = parts[1] === '(none)' ? null : parts[1];
    state.lastBestMove = move;
  }
}

// Serialized engine call: at most one 'go' in flight.
// Resolves with { cp, best } when the engine reports a bestmove (or on timeout).
function engineCall(fen, depth, onDone, searchMove = null) {
  engineQueue.push({ fen, depth, onDone, searchMove });
  drainEngineQueue();
}

function drainEngineQueue() {
  if (engineBusy) return;
  const job = engineQueue.shift();
  if (!job) return;
  if (!state.engine) { if (job.onDone) job.onDone(null, null); drainEngineQueue(); return; }

  engineBusy = true;
  state.lastBestMove = null;
  state.lastEval = null;

  const start = Date.now();
  let settled = false;
  const poll = setInterval(() => {
    if (settled) return;
    // Fresh bestmove (non-null after reset) or timeout
    if (state.lastBestMove !== null || Date.now() - start > 60000) {
      settled = true;
      clearInterval(poll);
      engineBusy = false;
      const cp = state.lastEval ? state.lastEval.cp : null;
      const best = state.lastBestMove;
      if (job.onDone) job.onDone(cp, best, state.lastEval);
      drainEngineQueue();
    }
  }, 100);

  try {
    state.engine.postMessage('position fen ' + job.fen);
    state.engine.postMessage('go depth ' + job.depth + (job.searchMove ? ' searchmoves ' + job.searchMove : ''));
  } catch (err) {
    clearInterval(poll);
    engineBusy = false;
    if (job.onDone) job.onDone(null, null);
    drainEngineQueue();
  }
}

// ---------- difficulty ----------
const LEVELS = {
  1: { name: 'Novice', rating: 800, depth: 3, blunder: 0.35, label: 'Novice — makes mistakes often' },
  2: { name: 'Club', rating: 1200, depth: 7, blunder: 0.12, label: 'Club — solid, occasional slip' },
  3: { name: 'Strong', rating: 1600, depth: 10, blunder: 0.03, label: 'Strong — rarely errs' },
  4: { name: 'Master', rating: 2000, depth: 14, blunder: 0.0, label: 'Master — near-perfect' },
};

// ---------- game logic ----------
function currentFen() {
  // replay history up to viewIndex
  const g = new Chess();
  for (let i = 0; i < state.viewIndex; i++) {
    const mv = state.history[i];
    if (mv) g.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
  }
  return g.fen();
}

function resetGame() {
  state.gameId = newGameId();
  state.game = new Chess();
  state.history = [];
  state.viewIndex = 0;
  state.feedback = null;
  selectedSquare = null;
  demoMove = null;
  renderBoard();
  renderMoveList();
  renderFeedback();
  updateRatingSummary();
  saveGame().catch(() => {});
}

let saveQueue = Promise.resolve();
function saveGame() {
  const snapshot = {
    game_id: state.gameId,
    history: state.history.map(m => ({ from: m.from, to: m.to, san: m.san, color: m.color, promotion: m.promotion, score: m.score, assessment: m.assessment, scoreVersion: m.scoreVersion })),
    view_index: state.viewIndex, level: state.level, orientation: state.orientation,
  };
  // Preserve the order of saves, including the terminal position before a new game.
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    const response = await fetch('/api/game', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot) });
    if (!response.ok) throw new Error('Game save failed');
  });
  return saveQueue;
}

let recordingGames = false;
async function flushCompletedGames() {
  if (recordingGames) return;
  recordingGames = true;
  try {
    const pending = LS.get('pendingCompletedGames', []);
    for (const game of pending) {
      try {
        const response = await fetch('/api/games', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(game) });
        if (!response.ok) continue;
        LS.set('pendingCompletedGames', LS.get('pendingCompletedGames', []).filter(item => item.id !== game.id));
        if (state.gameId === game.id && state.game.isGameOver() && state.feedback) {
          state.feedback.text = state.feedback.text.replace('Saving game to your ratings…', 'Game recorded in your ratings.');
          renderFeedback();
        }
        updateRatingSummary();
        if (location.hash.includes('ratings')) renderRatings();
      } catch { /* Retry on the next interval or page load. */ }
    }
  } finally { recordingGames = false; }
}

function completeGame() {
  const game = state.game;
  if (!game.isGameOver()) return false;
  const result = game.isCheckmate() ? (game.turn() === 'b' ? 'win' : 'loss') : 'draw';
  const reason = game.isCheckmate() ? 'checkmate' : game.isStalemate() ? 'stalemate' : game.isThreefoldRepetition() ? 'threefold repetition' : game.isInsufficientMaterial() ? 'insufficient material' : 'the fifty-move rule';
  const level = LEVELS[state.level];
  const record = { id: state.gameId, result, opponent: `Stockfish (${level.name}; estimated ${level.rating})`, opponent_rating: level.rating, moves: state.history.length, fen: game.fen() };
  const pending = LS.get('pendingCompletedGames', []);
  if (!pending.some(item => item.id === record.id)) LS.set('pendingCompletedGames', [...pending, record]);
  state.feedback = { verdict: result === 'win' ? 'good' : result === 'loss' ? 'bad' : 'ok', text: `${result === 'win' ? 'You won' : result === 'loss' ? 'Stockfish won' : 'Draw'} by ${reason}. Saving game to your ratings…` };
  renderFeedback();
  flushCompletedGames();
  return true;
}

async function loadGame() {
  try {
    const r = await fetch('/api/game').then(r => r.json());
    const saved = r.state;
    if (!saved || !saved.history || !saved.history.length) return;
    state.gameId = /^[a-f0-9]{32}$/.test(saved.game_id || '') ? saved.game_id : newGameId();
    // Restore level and orientation
    if (saved.level) state.level = saved.level;
    if (saved.orientation) state.orientation = saved.orientation;
    // Replay history
    const g = new Chess();
    const restored = [];
    for (const m of saved.history) {
      const mv = g.move({ from: m.from, to: m.to, promotion: m.promotion || 'q' });
      if (mv) restored.push({ ...mv, score: m.score, assessment: m.assessment, scoreVersion: m.scoreVersion });
    }
    state.game = g;
    state.history = restored;
    state.viewIndex = Math.max(0, Math.min(saved.view_index ?? restored.length, restored.length));
    state.feedback = null;
    $$('#difficulty-row button').forEach(button => button.classList.toggle('active', Number(button.dataset.level) === state.level));
    renderBoard();
    renderMoveList();
    renderFeedback();
    updateRatingSummary();
    if (state.game.isGameOver()) { saveGame().catch(() => {}); completeGame(); }
    else if (state.game.turn() === 'b') engineReply();
    const lastWhite = state.history.map(m => m.color).lastIndexOf('w');
    if (lastWhite >= 0 && state.history[lastWhite].scoreVersion !== 4) analyzeAndFeedback(state.history[lastWhite], state.history.slice(0, lastWhite + 1));
  } catch {}
}

function makeMove(from, to, promotion) {
  const g = new Chess(currentFen());
  const move = g.move({ from, to, promotion: promotion || 'q' });
  if (!move) return false;

  // apply to real history
  const real = currentDisplayedGame();
  const newHistory = state.history.slice(0, state.viewIndex);
  const realMove = real.move({ from, to, promotion: promotion || 'q' });
  if (!realMove) return false;
  newHistory.push(realMove);
  state.history = newHistory;
  state.game = real;
  state.viewIndex = state.history.length;

  renderBoard();
  renderMoveList();
  renderFeedback();
  saveGame().catch(() => {});
  const ended = completeGame();
  if (!ended) engineReply();
  analyzeAndFeedback(realMove, newHistory);
  return true;
}

const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

function engineLine(game, pv) {
  const g = new Chess(game.fen());
  const line = [];
  for (const uci of (pv || []).slice(0, 3)) {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) break;
    try {
      const move = g.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (!move) break;
      line.push(move);
    } catch { break; }
  }
  return line;
}

function moveFacts(move) {
  const facts = [];
  if (move.san.includes('#')) facts.push('it delivers checkmate and wins the game');
  else if (move.san.includes('+')) facts.push('it puts the opposing king in check');
  if (move.captured) facts.push(`it captures ${move.captured === 'n' ? 'a knight' : 'a ' + PIECE_NAMES[move.captured]} on ${move.to}`);
  if (move.san.startsWith('O-O')) facts.push('it castles, moving your king and rook');
  if ((move.piece === 'n' && ['b1', 'g1'].includes(move.from)) || (move.piece === 'b' && ['c1', 'f1'].includes(move.from))) facts.push(`it develops your ${PIECE_NAMES[move.piece]} from ${move.from}`);
  if (move.piece === 'p' && ['d4', 'e4'].includes(move.to)) facts.push('it advances a central pawn');
  if (move.promotion) facts.push(`it promotes your pawn to a ${PIECE_NAMES[move.promotion]}`);
  return facts;
}

function coachingComment(move, score, best, alternative, loss, mateDifference, depth, line) {
  const label = score >= 8 ? 'Good move' : score >= 5 ? 'Playable move' : 'Watch out';
  const parts = [`${label}: you played ${move.san}.`];
  const facts = moveFacts(move);
  if (facts.length) parts.push(facts.join(' and ').replace(/^it/, 'It') + '.');
  if (best) {
    parts.push(`Stockfish also chose ${move.san} at depth ${depth}.`);
    if (!facts.length) parts.push('The engine line alone does not establish a simple strategic reason for its choice.');
  } else {
    const first = line[0];
    if (first?.captured) {
      parts.push(`Look at ${first.san}: Black can capture your ${PIECE_NAMES[first.captured]} on ${first.to}. Check whether you can recapture or have a stronger reply.`);
    } else if (first?.san.includes('#')) {
      parts.push(`Stockfish's reply ${first.san} is checkmate.`);
    } else if (first?.san.includes('+')) {
      parts.push(`Stockfish's suggested reply ${first.san} gives check.`);
    } else {
      parts.push('The engine prefers another move, but this line does not show a simple immediate threat to explain the difference.');
    }
    if (alternative) parts.push(`Stockfish preferred ${alternative}.`);
    parts.push(mateDifference ? 'The engine sees a forced-mate difference between the choices.' : loss < 5 ? 'At this depth, it evaluates the moves as essentially equal; small differences can change with deeper analysis.' : `It estimates the resulting position is ${(loss / 100).toFixed(1)} pawns worse than after its preferred move; that is an evaluation, not necessarily material already lost.`);
  }
  if (line.length) parts.push(`One possible continuation is ${line.map(m => m.san).join(' ')}.`);
  return parts.join(' ');
}

function analyzeAndFeedback(realMove, history) {
  const index = history.length - 1;
  const gameId = state.gameId;
  const before = new Chess();
  for (const move of history.slice(0, -1)) before.move({ from: move.from, to: move.to, promotion: move.promotion });
  const after = new Chess(before.fen());
  after.move({ from: realMove.from, to: realMove.to, promotion: realMove.promotion });
  const depth = Math.max(9, LEVELS[state.level].depth);
  const uci = realMove.from + realMove.to + (realMove.promotion || '');
  const finish = (bestCp, best, afterCp, afterInfo) => {
    if (state.gameId !== gameId || state.history[index] !== realMove) return;
    if (bestCp === null || afterCp === null || !best) {
      realMove.assessment = 'Engine analysis was unavailable for this move.';
    } else {
      const loss = Math.max(0, bestCp - afterCp);
      const score = best === uci ? 10 : Math.max(0, 9 - Math.floor(loss / 30));
      let alternative = '';
      try {
        const suggested = new Chess(before.fen()).move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] });
        if (suggested) alternative = `${suggested.san} (${suggested.from} to ${suggested.to})`;
      } catch { /* Invalid engine output should not be presented as a move. */ }
      realMove.score = score;
      realMove.scoreVersion = 4;
      const line = engineLine(after, afterInfo?.pv);
      realMove.assessment = coachingComment(realMove, score, best === uci, alternative, loss, Math.abs(bestCp) >= 99000 || Math.abs(afterCp) >= 99000, depth, line);
    }
    renderMoveList();
    if (!state.game.isGameOver() && state.viewIndex >= history.length) {
      state.feedback = { verdict: realMove.score >= 8 ? 'good' : realMove.score <= 4 ? 'bad' : 'ok', text: realMove.assessment, score: realMove.score };
      renderFeedback();
    }
    saveGame().catch(() => {});
  };
  engineCall(before.fen(), depth, (bestCp, best, bestInfo) => {
    if (state.gameId !== gameId || state.history[index] !== realMove) return;
    if (after.isGameOver()) {
      finish(bestCp, best, after.isCheckmate() ? 100000 : 0, null);
    } else if (best === uci) {
      finish(bestCp, best, bestCp, bestInfo ? { ...bestInfo, pv: bestInfo.pv.slice(1) } : null);
    } else {
      // Evaluate the chosen move as a restricted root search from the same position
      // and perspective as the engine's preferred move.
      engineCall(before.fen(), depth, (cp, ignored, info) => finish(bestCp, best, cp, info ? { ...info, pv: info.pv.slice(1) } : null), uci);
    }
  });
}

function engineReply() {
  // Only engine plays if it's engine's turn
  if (state.game.turn() !== 'b') return;
  if (state.game.isGameOver()) return;

  const fenAtCall = state.game.fen();
  const historyLenAtCall = state.history.length;
  const level = LEVELS[state.level];

  window.__engineReplyCalled = (window.__engineReplyCalled || 0) + 1;
  engineCall(fenAtCall, level.depth, (cp, best) => {
    window.__engineReplyCallback = (window.__engineReplyCallback || 0) + 1;
    window.__engineReplyBest = best;
    window.__engineReplyHistoryLen = state.history.length;
    window.__engineReplyHistoryLenAtCall = historyLenAtCall;
    window.__engineReplyTurn = state.game.turn();
    // Bail if the game has moved on since this call was made
    if (state.history.length !== historyLenAtCall || state.game.fen() !== fenAtCall) return;
    if (state.game.turn() !== 'b') return;
    if (state.game.isGameOver()) return;

    const g = new Chess(fenAtCall);
    let bestMove = best;

    if (level.blunder > 0 && Math.random() < level.blunder) {
      const moves = g.moves({ verbose: true });
      const filtered = moves.filter(m => m.san !== bestMove);
      if (filtered.length) bestMove = filtered[Math.floor(Math.random() * filtered.length)].san;
      const found = moves.find(m => m.san === bestMove);
      if (found) bestMove = found.from + found.to;
    }

    if (!bestMove) return;

    // Parse the UCI move (e2e4) or SAN
    let from = null, to = null, promotion = null;
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(bestMove)) {
      from = bestMove.slice(0, 2); to = bestMove.slice(2, 4);
      promotion = bestMove.length > 4 ? bestMove[4] : null;
    } else {
      const moves = g.moves({ verbose: true });
      const found = moves.find(m => m.san === bestMove);
      if (found) { from = found.from; to = found.to; promotion = found.promotion; }
    }
    if (!from) return;

    // Reconstruct the live position, even if the player is browsing earlier moves.
    const real = new Chess();
    for (const move of state.history) real.move({ from: move.from, to: move.to, promotion: move.promotion });
    const realMove = real.move({ from, to, promotion: promotion || 'q' });
    if (!realMove) return;

    const realHistory = state.history.slice();
    realHistory.push(realMove);
    state.history = realHistory;
    state.game = real;
    state.viewIndex = state.history.length;

    renderBoard();
    renderMoveList();
    renderFeedback();
    saveGame().catch(() => {});
    completeGame();

    // Keep the user's move feedback visible — the engine's reply is shown in the move list.
  });
}

async function engineExplain(fen, san) {
  // The explanation is LLM-generated. For now, use a template based on eval.
  // The live LLM chat box can give deeper explanations.
  return `I played ${san} to ${san.endsWith('+') || san.endsWith('#') ? 'give check' : 'develop'}. Ask the chat box for a deeper why.`;
}

// ---------- feedback UI ----------
function renderFeedback() {
  const el = $('#feedback');
  const v = $('#verdict');
  const t = $('#feedback-text');
  if (!state.feedback) {
    v.className = 'verdict ok'; v.textContent = 'Move';
    t.textContent = 'Your turn. Make a move.';
    return;
  }
  const { verdict, text, score } = state.feedback;
  v.className = 'verdict ' + (verdict === 'good' ? 'good' : verdict === 'bad' ? 'bad' : 'ok');
  v.textContent = state.game.isGameOver() ? 'Game over' : score === undefined ? 'Position' : score >= 8 ? 'Good move' : score >= 5 ? 'Playable move' : 'Watch out';
  t.textContent = score !== undefined ? `${text} (${score}/10)` : text;
}

function renderMoveList() {
  const el = $('#move-list');
  if (!el) return;
  if (!state.history.length) { el.innerHTML = '<div class="muted" style="padding:8px 0">No moves yet.</div>'; return; }
  let html = '';
  for (let i = state.history.length - 1; i >= 0; i--) {
    const mv = state.history[i];
    const num = Math.floor(i / 2) + 1;
    const side = i % 2 === 0 ? '1.' : '...';
    const active = i < state.viewIndex ? (i === state.viewIndex - 1 ? ' active' : '') : ' future';
    const userColor = 'w';
    const isHuman = mv.color === userColor;
    const score = mv.scoreVersion === 4 ? mv.score : undefined;
    const scoreHtml = (isHuman && score !== undefined && score !== null)
      ? `<span class="score-badge score-${score >= 7 ? 'good' : score >= 4 ? 'ok' : 'bad'}" data-index="${i}">${score}/10</span>`
      : '';
    const fromTo = (!isHuman && mv.from && mv.to) ? `<span class="move-arrow">${mv.from}→${mv.to}</span>` : '';
    html += `<div class="mv${active}" data-index="${i}"><span>${num}${i % 2 === 1 ? '...' : '.'} </span><span>${mv.san}</span>${fromTo}${scoreHtml}</div>`;
    if (isHuman && mv.scoreVersion === 4 && mv.assessment && i === state.viewIndex - 1) html += `<div class="mv-assessment">${escapeHtml(mv.assessment)}</div>`;

  }
  el.innerHTML = html;
  el.scrollTop = 0;
  el.querySelectorAll('.mv').forEach(row => {
    row.addEventListener('click', () => {
      const idx = parseInt(row.dataset.index, 10);
      state.viewIndex = idx + 1;
      renderBoard(); renderMoveList();
      const move = state.history[idx];
      if (move?.color === 'w' && move.scoreVersion !== 4) {
        move.assessment = 'Analyzing this move…';
        analyzeAndFeedback(move, state.history.slice(0, idx + 1));
      }
    });
  });

}

function renderRatingSummary() { updateRatingSummary(); }

async function updateRatingSummary() {
  const el = $('#rating-summary');
  if (!el) return;
  try {
    const r = await fetch('/api/rating').then(r => r.json());
    const g2 = r.glicko2 || {};
    const mu = g2.mu ?? 1500;
    el.innerHTML = `<strong style="font-size:1.3rem">${Math.round(mu)}</strong> <span class="muted">Glicko-2</span><br><span class="muted" style="font-size:.78rem">${r.count || 0} games played</span>`;
  } catch { el.innerHTML = '<span class="muted">Rating unavailable</span>'; }
}

// ---------- puzzles ----------
let puzzlesData = [];
async function initPuzzlesData() {
  try {
    const r = await fetch('/api/puzzles').then(r => r.json());
    puzzlesData = r.puzzles || [];
  } catch { puzzlesData = []; }
}

function renderPuzzles() {
  const el = $('#puzzle-container');
  if (!el) return;
  if (!puzzlesData.length) { el.innerHTML = '<div class="empty">No puzzles loaded.</div>'; return; }
  const puzzle = puzzlesData[state.puzzleIndex % puzzlesData.length];
  const g = new Chess(puzzle.fen);
  const board = g.board();

  let html = `<h3 style="margin-top:0">${puzzle.title}</h3>`;
  html += `<div class="muted" style="margin-bottom:8px">${puzzle.hint}</div>`;
  html += `<div class="puzzle-board">`;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      const light = (r + c) % 2 === 0;
      const piece = cell ? cell.type.toUpperCase() : '';
      const color = cell ? cell.color : '';
      html += `<div class="square ${light ? 'light' : 'dark'}" data-r="${r}" data-c="${c}">${cell ? `<span class="glyph ${color === 'w' ? 'white' : 'black'}">${color === 'w' ? GLYPHS_WHITE[cell.type] : GLYPHS_BLACK[cell.type]}&#xfe0e;</span>` : ''}</div>`;
    }
  }
  html += `</div>`;
  html += `<div style="margin-top:10px"><span class="badge">Difficulty ${puzzle.difficulty}</span> <span class="badge">${puzzle.theme}</span></div>`;
  el.innerHTML = html;

  // click handler for puzzle squares
  let selected = null;
  el.querySelectorAll('.square').forEach(sq => {
    sq.addEventListener('click', () => {
      const r = parseInt(sq.dataset.r, 10), c = parseInt(sq.dataset.c, 10);
      const cell = board[r][c];
      if (selected) {
        const fromR = selected.r, fromC = selected.c;
        const fromFile = fromC, fromRank = 7 - fromR;
        const toFile = c, toRank = 7 - r;
        const fromSq = squareName(fromFile, fromRank);
        const toSq = squareName(toFile, toRank);
        const g2 = new Chess(puzzle.fen);
        const moves = g2.moves({ verbose: true });
        const m = moves.find(mv => mv.from === fromSq && mv.to === toSq);
        if (m) {
          const isCorrect = puzzle.solution && m.san === puzzle.solution;
          if (isCorrect) {
            sq.classList.add('hl');
            el.querySelector('.square')?.classList.remove('hl-bad');
            alert('Correct! ' + m.san + ' is the best move.');
            savePuzzleAttempt(puzzle.id, true);
            state.puzzleSolved = true;
          } else {
            sq.classList.add('hl-bad');
            alert('Not quite. Try again.');
            savePuzzleAttempt(puzzle.id, false);
          }
          selected = null;
          return;
        }
      }
      if (cell) {
        selected = { r, c };
        el.querySelectorAll('.square').forEach(s => s.classList.remove('hl', 'hl-bad'));
        sq.classList.add('hl');
      } else {
        selected = null;
        el.querySelectorAll('.square').forEach(s => s.classList.remove('hl', 'hl-bad'));
      }
    });
  });
}

async function savePuzzleAttempt(puzzleId, solved) {
  try { await fetch('/api/puzzle_attempts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ puzzle_id: puzzleId, solved }) }); } catch {}
}

// ---------- learn page ----------
async function renderLearn() {
  const el = $('#learn-container');
  if (!el) return;
  el.innerHTML = '<div class="muted">Loading…</div>';
  try {
    const r = await fetch('/api/education').then(r => r.json());
    el.innerHTML = r.sections.map(s => `
      <div class="card" style="margin-bottom:10px">
        <h3>${s.title}</h3>
        <p style="line-height:1.55;color:#c8d2dc">${s.body}</p>
      </div>`).join('');
  } catch { el.innerHTML = '<div class="empty">Could not load education content.</div>'; }
}

// ---------- ratings ----------
async function renderRatings() {
  const el = $('#rating-ring');
  const num = $('#rating-num');
  const detail = $('#rating-detail');
  const list = $('#games-list');
  try {
    const r = await fetch('/api/rating').then(r => r.json());
    const g2 = r.glicko2 || {};
    const mu = Math.round(g2.mu ?? 1500);
    num.textContent = mu;
    // ring fill: map 1200-1900 to 0-360deg
    const fill = Math.max(0, Math.min(360, (mu - 1200) / (1900 - 1200) * 360));
    el.style.setProperty('--fill', fill + 'deg');
    detail.textContent = `${r.count || 0} games played · uncertainty ${Math.round((g2.phi || 0.6) * 100) / 100}`;
    if (list) {
      const g = await fetch('/api/games').then(r => r.json());
      list.innerHTML = g.games && g.games.length ? g.games.map(game => `
        <div class="card" style="margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <div><strong>${game.opponent}</strong><div class="muted" style="font-size:.75rem">${game.date}</div></div>
            <div><span class="badge ${game.result === 'win' ? 'good' : game.result === 'loss' ? 'bad' : 'ok'}">${game.result}</span></div>
          </div>
          <div class="muted" style="font-size:.75rem;margin-top:6px">${game.moves} moves · ${Math.round(game.rating_before)} → ${Math.round(game.rating_after)}</div>
        </div>`).join('') : '<div class="empty">No games yet. Play one!</div>';
    }
  } catch {
    if (detail) detail.textContent = 'Rating unavailable';
  }
}

// ---------- chat ----------
function initChat() {
  const input = $('#chat-input');
  const send = $('#chat-send');

  send.addEventListener('click', () => sendChatMessage());
  const panel = $('#chat-sidebar'), open = $('#open-chat'), toggle = $('#close-chat');
  const messages = $('#chat-messages'), inputRow = $('#chat-input-row');
  const mobile = window.matchMedia('(max-width: 767px)');
  let expanded = LS.get('chessChatExpanded', true);
  function renderChatState() {
    const collapsed = mobile.matches && !expanded;
    panel.classList.toggle('is-collapsed', collapsed);
    messages.hidden = collapsed;
    inputRow.hidden = collapsed;
    open.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? 'Open' : 'Minimise';
  }
  function setOpen(value, scroll = false) {
    expanded = value;
    LS.set('chessChatExpanded', value);
    renderChatState();
    if (value) {
      if (location.hash && location.hash !== '#/play') { location.hash = '#/play'; route(); }
      pollChat();
      if (scroll) requestAnimationFrame(() => panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }
  }
  open.addEventListener('click', () => setOpen(true, true));
  toggle.addEventListener('click', () => setOpen(!expanded));
  mobile.addEventListener('change', renderChatState);
  renderChatState();
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
  });

  // poll for replies
  setInterval(pollChat, 3000);
  pollChat();
}

async function sendChatMessage() {
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  const id = (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 32) : Array.from({length: 32}, () => Math.floor(Math.random() * 16).toString(16)).join(''));
  addChatBubble('user', text);
  // send current game context so the coach can ground answers
  const context = [
    'Current FEN: ' + currentFen(),
    'Legal moves in this position (SAN): ' + currentDisplayedGame().moves().join(', '),
    'Difficulty: ' + (LEVELS[state.level] ? LEVELS[state.level].name : '?'),
    'Moves so far: ' + state.history.slice(0, state.viewIndex).slice(-12).map(m => m.san || m.lan || m.text || '').join(' '),
  ].join('\n');
  try {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: text, id, context }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not send message.');
    await pollChat();
  } catch (error) { input.value = text; addChatBubble('hermes', error.message || 'Could not send. Is the server running?'); }
}

function addChatBubble(who, text) {
  const log = $('#chat-messages');
  if (!log) return;
  const div = document.createElement('div');
  div.className = 'chat-msg ' + (who === 'user' ? 'user' : 'hermes');
  div.innerHTML = `<div class="who">${who === 'user' ? 'You' : 'Hermes'}</div><div>${escapeHtml(text)}</div>`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function chatMoveButtons(answer) {
  const tokens = new Set((answer.match(/\b(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8][a-h][1-8][qrbn]?|O-O(?:-O)?[+#]?)\b/g) || []));
  const legal = currentDisplayedGame().moves({ verbose: true });
  return legal.filter(m => tokens.has(m.san.replace(/[+#]$/, '')) || tokens.has(m.san) || tokens.has(m.from + m.to + (m.promotion || ''))).slice(0, 5)
    .map(m => `<button class="chat-move" type="button" data-from="${m.from}" data-to="${m.to}" data-promotion="${m.promotion || ''}">Show ${escapeHtml(m.san)}</button>`).join('');
}

function showChatMove(button) {
  const from = button.dataset.from, to = button.dataset.to;
  const legal = currentDisplayedGame().moves({ verbose: true }).some(m => m.from === from && m.to === to && (m.promotion || '') === button.dataset.promotion);
  if (!legal) { button.textContent = 'Move not legal in this position'; return; }
  demoMove = { from, to }; renderBoard();
  clearTimeout(demoTimer); demoTimer = setTimeout(() => { demoMove = null; renderBoard(); }, 4000);
  $('#board-2d').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function escapeHtml(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

async function pollChat() {
  try {
    const r = await fetch('/api/chat').then(r => r.json());
    const messages = r.messages || [];
    const log = $('#chat-messages');
    if (!log) return;
    // render from server (source of truth)
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = messages.map(m => `
      <div class="chat-msg user"><div class="who">You</div><div>${escapeHtml(m.question)}</div></div>
      ${m.answer ? `<div class="chat-msg hermes"><div class="who">Hermes</div><div>${escapeHtml(m.answer)}</div><div>${chatMoveButtons(m.answer)}</div></div>` : (['queued', 'dispatching', 'working'].includes(m.status) ? `<div class="chat-msg hermes"><div class="who">Hermes</div><div class="muted">${Date.now() / 1000 - m.updated > 120 ? 'Still waiting for Hermes. Check the Chess Telegram group if this persists.' : 'Thinking…'}</div></div>` : '')}
    `).join('');
    log.querySelectorAll('.chat-move').forEach(button => button.addEventListener('click', () => showChatMove(button)));
    if (atBottom) log.scrollTop = log.scrollHeight;
  } catch {}
}

// ---------- buttons ----------
function initButtons() {
  $('#btn-new')?.addEventListener('click', () => { resetGame(); });
  $('#btn-undo')?.addEventListener('click', () => {
    if (state.game.isGameOver()) return; // A recorded game remains final; start a new one to play again.
    if (state.history.length) { state.history.pop(); if (state.history.length && state.history[state.history.length - 1].color === 'w') state.history.pop(); state.viewIndex = state.history.length; state.game = currentDisplayedGame(); state.feedback = null; selectedSquare = null; renderBoard(); renderMoveList(); renderFeedback(); saveGame().catch(() => {}); }
  });
  $('#btn-back')?.addEventListener('click', () => {
    if (state.viewIndex > 0) { state.viewIndex--; renderBoard(); renderMoveList(); }
  });
  $('#btn-forward')?.addEventListener('click', () => {
    if (state.viewIndex < state.history.length) { state.viewIndex++; renderBoard(); renderMoveList(); }
  });
  $('#btn-flip')?.addEventListener('click', () => { state.orientation = state.orientation === 'w' ? 'b' : 'w'; renderBoard(); });
  $$('#difficulty-row button').forEach(btn => {
    btn.addEventListener('click', () => {
      state.level = parseInt(btn.dataset.level, 10);
      $$('#difficulty-row button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      resetGame();
    });
  });
  $('#btn-next-puzzle')?.addEventListener('click', () => { state.puzzleIndex = (state.puzzleIndex + 1) % Math.max(1, puzzlesData.length); renderPuzzles(); });
  $('#btn-reset-puzzle')?.addEventListener('click', () => { state.puzzleSolved = false; renderPuzzles(); });
  $('#btn-save')?.addEventListener('click', () => {
    saveGame().catch(() => {});
    const btn = $('#btn-save');
    if (btn) { btn.textContent = 'Saved ✓'; setTimeout(() => btn.textContent = 'Save game', 1500); }
  });

}

initButtons();
