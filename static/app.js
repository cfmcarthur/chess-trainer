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
const state = {
  game: new Chess(),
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
window.addEventListener('load', () => { route(); initBoard(); resetGame(); initEngine(); initChat(); initPuzzlesData(); });

// ---------- 2D board ----------
const GLYPHS_WHITE = { p:'♙', r:'♖', n:'♘', b:'♗', q:'♕', k:'♔' };
const GLYPHS_BLACK = { p:'♟', r:'♜', n:'♞', b:'♝', q:'♛', k:'♚' };
let selectedSquare = null;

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
        glyph = `<span class="glyph ${isWhite ? 'white' : 'black'}">${g2}</span>`;
      }

      // coordinate labels on edge squares
      let coord = '';
      if (displayCol === 0) coord += `<span class="coord rank">${rank + 1}</span>`;
      if (displayRow === 7) coord += `<span class="coord file">${String.fromCharCode(97 + file)}</span>`;

      const classes = ['sq', light ? 'light' : 'dark'];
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

  if (cell && cell.color === g.turn()) {
    selectedSquare = { file, rank };
    renderBoard();
  }
}

function attemptMove(from, to) {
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
    if (mMulti && mMulti[1] === '1') {
      let cp = null;
      if (mCp) cp = parseInt(mCp[1], 10);
      else if (mMate) cp = mMate[1].startsWith('-') ? -100000 : 100000;
      state.lastEval = { depth: mDepth ? parseInt(mDepth[1], 10) : 0, cp };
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
function engineCall(fen, depth, onDone) {
  engineQueue.push({ fen, depth, onDone });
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
      if (job.onDone) job.onDone(cp, best);
      drainEngineQueue();
    }
  }, 100);

  try {
    state.engine.postMessage('position fen ' + job.fen);
    state.engine.postMessage('go depth ' + job.depth);
  } catch (err) {
    clearInterval(poll);
    engineBusy = false;
    if (job.onDone) job.onDone(null, null);
    drainEngineQueue();
  }
}

// ---------- difficulty ----------
const LEVELS = {
  1: { name: 'Novice', depth: 3, blunder: 0.35, label: 'Novice — makes mistakes often' },
  2: { name: 'Club', depth: 7, blunder: 0.12, label: 'Club — solid, occasional slip' },
  3: { name: 'Strong', depth: 10, blunder: 0.03, label: 'Strong — rarely errs' },
  4: { name: 'Master', depth: 14, blunder: 0.0, label: 'Master — near-perfect' },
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
  state.game = new Chess();
  state.history = [];
  state.viewIndex = 0;
  state.feedback = null;
  renderBoard();
  renderMoveList();
  renderFeedback();
  updateRatingSummary();
  saveGame();
}

function saveGame() {
  try {
    fetch('/api/game', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        history: state.history.map(m => ({ from: m.from, to: m.to, san: m.san, color: m.color, score: m.score, assessment: m.assessment, promotion: m.promotion })),
        view_index: state.viewIndex,
        level: state.level,
        orientation: state.orientation,
      }),
    }).catch(() => {});
  } catch {}
}

async function loadGame() {
  try {
    const r = await fetch('/api/game').then(r => r.json());
    const saved = r.state;
    if (!saved || !saved.history || !saved.history.length) return;
    // Restore level and orientation
    if (saved.level) state.level = saved.level;
    if (saved.orientation) state.orientation = saved.orientation;
    // Replay history
    const g = new Chess();
    const restored = [];
    for (const m of saved.history) {
      const mv = g.move({ from: m.from, to: m.to, promotion: m.promotion || 'q' });
      if (mv) restored.push({ ...mv, score: m.score, assessment: m.assessment });
    }
    state.game = g;
    state.history = restored;
    state.viewIndex = Math.min(saved.view_index || restored.length, restored.length);
    state.feedback = null;
    renderBoard();
    renderMoveList();
    renderFeedback();
    updateRatingSummary();
  } catch {}
}

function makeMove(from, to, promotion) {
  const g = new Chess(currentFen());
  const move = g.move({ from, to, promotion: promotion || 'q' });
  if (!move) return false;

  // apply to real history
  const real = new Chess(state.game.fen());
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
  saveGame();

  // Fire feedback and engine reply in the background — the board stays responsive.
  analyzeAndFeedback(realMove, newHistory);
  engineReply();
  return true;
}

function analyzeAndFeedback(realMove, history) {
  const g = new Chess();
  for (let i = 0; i < history.length; i++) g.move({ from: history[i].from, to: history[i].to, promotion: history[i].promotion });

  const fenAfter = g.fen();
  const depth = LEVELS[state.level].depth;
  const userColor = realMove.color;

  engineCall(fenAfter, depth, (cp, best) => {
    // Don't update feedback if the game has moved on
    if (state.viewIndex !== history.length) return;

    let verdict = 'ok', text = '', score = 5, assessment = '';
    if (cp !== null) {
      // cp is white's perspective; convert to user's perspective
      const userCp = userColor === 'w' ? cp : -cp;
      if (userCp > 100) {
        verdict = 'good'; score = 9;
        text = `Strong move — your position improved by about ${Math.round(userCp / 100)} pawns.`;
        assessment = `Score 9/10: your move left the position roughly ${Math.round(userCp / 100)} pawns better for you. That's a strong, confident move.`;
      } else if (userCp > 0) {
        verdict = 'ok'; score = 7;
        text = `Reasonable move — slightly better (${Math.round(userCp / 100)} pawns).`;
        assessment = `Score 7/10: your move kept a slight edge (~${Math.round(userCp / 100)} pawns). Solid but not exceptional.`;
      } else if (userCp > -100) {
        verdict = 'ok'; score = 5;
        text = `A little weak — roughly ${Math.round(-userCp / 100)} pawns worse.`;
        assessment = `Score 5/10: your move gave up about ${Math.round(-userCp / 100)} pawns of advantage. Playable but suboptimal.`;
      } else if (userCp > -200) {
        verdict = 'bad'; score = 3;
        text = `A mistake — about ${Math.round(-userCp / 100)} pawns worse than best.`;
        assessment = `Score 3/10: your move was about ${Math.round(-userCp / 100)} pawns worse than best. That's a clear inaccuracy.`;
      } else {
        verdict = 'bad'; score = 1;
        text = `A mistake — about ${Math.round(-userCp / 100)} pawns worse than best.`;
        assessment = `Score 1/10: your move was about ${Math.round(-userCp / 100)} pawns worse than best. That's a serious error.`;
      }
    } else {
      verdict = 'ok'; score = 5; text = 'The engine did not return a clean evaluation.';
      assessment = 'Score 5/10: no evaluation available. Try asking the chat box for a deeper assessment.';
    }

    // Store score and assessment on the move object
    const moveObj = history[history.length - 1];
    if (moveObj) { moveObj.score = score; moveObj.assessment = assessment; }

    state.feedback = { verdict, text, best: best || null, score, assessment };
    renderFeedback();
    renderMoveList();
  });
}

function engineReply() {
  // Only engine plays if it's engine's turn
  if (state.game.turn() !== (state.orientation === 'w' ? 'b' : 'w')) return;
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
    if (state.history.length !== historyLenAtCall) return;
    if (state.game.turn() !== (state.orientation === 'w' ? 'b' : 'w')) return;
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

    const real = new Chess(state.game.fen());
    const realMove = real.move({ from, to, promotion: promotion || 'q' });
    if (!realMove) return;

    const realHistory = state.history.slice(0, state.viewIndex);
    realHistory.push(realMove);
    state.history = realHistory;
    state.game = real;
    state.viewIndex = state.history.length;

    renderBoard();
    renderMoveList();
    renderFeedback();
    saveGame();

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
  v.textContent = verdict === 'good' ? 'Good move' : verdict === 'bad' ? 'Mistake' : 'Ok';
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
    const userColor = state.orientation === 'w' ? 'w' : 'b';
    const isHuman = mv.color === userColor;
    const score = mv.score;
    const scoreHtml = (isHuman && score !== undefined && score !== null)
      ? `<span class="score-badge score-${score >= 7 ? 'good' : score >= 4 ? 'ok' : 'bad'}" data-index="${i}">${score}/10</span>`
      : '';
    const fromTo = (!isHuman && mv.from && mv.to) ? `<span class="move-arrow">${mv.from}→${mv.to}</span>` : '';
    html += `<div class="mv${active}" data-index="${i}"><span>${num}${i % 2 === 1 ? '...' : '.'} </span><span>${mv.san}</span>${fromTo}${scoreHtml}</div>`;
    // Show assessment if this move is the selected/active one and has assessment
    if (isHuman && mv.assessment && i === state.viewIndex - 1) {
      html += `<div class="mv-assessment" data-index="${i}">${mv.assessment}</div>`;
    }
  }
  el.innerHTML = html;
  el.scrollTop = 0;
  el.querySelectorAll('.mv').forEach(row => {
    row.addEventListener('click', () => {
      const idx = parseInt(row.dataset.index, 10);
      // Toggle assessment visibility
      const existing = el.querySelector(`.mv-assessment[data-index="${idx}"]`);
      if (existing) {
        existing.remove();
        return;
      }
      const mv = state.history[idx];
      if (mv && mv.assessment) {
        const userColor = state.orientation === 'w' ? 'w' : 'b';
        if (mv.color === userColor) {
          const assessment = document.createElement('div');
          assessment.className = 'mv-assessment';
          assessment.dataset.index = idx;
          assessment.textContent = mv.assessment;
          row.insertAdjacentElement('afterend', assessment);
        }
      }
      state.viewIndex = idx + 1;
      renderBoard(); renderMoveList();
    });
  });
  // Score badge click also toggles assessment
  el.querySelectorAll('.score-badge').forEach(badge => {
    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(badge.dataset.index, 10);
      const existing = el.querySelector(`.mv-assessment[data-index="${idx}"]`);
      if (existing) {
        existing.remove();
        return;
      }
      const mv = state.history[idx];
      if (mv && mv.assessment) {
        const row = el.querySelector(`.mv[data-index="${idx}"]`);
        if (row) {
          const assessment = document.createElement('div');
          assessment.className = 'mv-assessment';
          assessment.dataset.index = idx;
          assessment.textContent = mv.assessment;
          row.insertAdjacentElement('afterend', assessment);
        }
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
      html += `<div class="square ${light ? 'light' : 'dark'}" data-r="${r}" data-c="${c}">${cell ? piece : ''}</div>`;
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
          const isMate = m.san.includes('#') || m.san.includes('+');
          const isCorrect = (puzzle.solution && m.san === puzzle.solution) || isMate;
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
    'Difficulty: ' + (LEVELS[state.level] ? LEVELS[state.level].name : '?'),
    'Moves so far: ' + state.history.slice(-12).map(m => m.san || m.lan || m.text || '').join(' '),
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
      ${m.answer ? `<div class="chat-msg hermes"><div class="who">Hermes</div><div>${escapeHtml(m.answer)}</div></div>` : (['queued', 'dispatching', 'working'].includes(m.status) ? `<div class="chat-msg hermes"><div class="who">Hermes</div><div class="muted">${Date.now() / 1000 - m.updated > 120 ? 'Still waiting for Hermes. Check the Chess Telegram group if this persists.' : 'Thinking…'}</div></div>` : '')}
    `).join('');
    if (atBottom) log.scrollTop = log.scrollHeight;
  } catch {}
}

// ---------- buttons ----------
function initButtons() {
  $('#btn-new')?.addEventListener('click', () => { resetGame(); });
  $('#btn-undo')?.addEventListener('click', () => {
    if (state.history.length) { state.history.pop(); state.viewIndex = state.history.length; state.game = new Chess(currentFen()); renderBoard(); renderMoveList(); }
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
    saveGame();
    const btn = $('#btn-save');
    if (btn) { btn.textContent = 'Saved ✓'; setTimeout(() => btn.textContent = 'Save game', 1500); }
  });

}

initButtons();

// Load saved game state on startup
loadGame();
