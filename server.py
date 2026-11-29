#!/usr/bin/env python3
"""Chess Trainer: standalone LAN site. Flask static frontend + JSON API.

Run: .venv/bin/python3 server.py  (set CHESS_HOST/CHESS_PORT to override)
"""
import json, os, re, sqlite3, time, uuid
import agent_chat
import math
from pathlib import Path
from flask import Flask, jsonify, request, send_file, abort

ROOT = Path(__file__).resolve().parent

# Load .env from the project dir if present (stdlib-only, no extra deps)
def _load_env():
    env_file = ROOT / '.env'
    if not env_file.exists():
        return
    for line in env_file.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        k, _, v = line.partition('=')
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v
_load_env()

STATIC = ROOT / 'static'
DATA = Path(os.environ.get('CHESS_DATA_DIR', str(Path.home() / '.local' / 'share' / 'chess-trainer')))
HOST = os.environ.get('CHESS_HOST', '192.168.1.88')
PORT = int(os.environ.get('CHESS_PORT', '3050'))
MAX_BODY = 65536

app = Flask(__name__)

# ---------- data ----------
def db():
    DATA.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DATA / 'chess.sqlite', timeout=10)
    c.execute('CREATE TABLE IF NOT EXISTS documents (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    c.execute('''CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued', created REAL NOT NULL, updated REAL NOT NULL)''')
    c.execute('''CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY, date TEXT NOT NULL, opponent TEXT NOT NULL,
        result TEXT NOT NULL, rating_after REAL NOT NULL, rating_before REAL NOT NULL,
        moves INTEGER NOT NULL, fen TEXT NOT NULL DEFAULT '')''')
    c.execute('''CREATE TABLE IF NOT EXISTS puzzle_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, puzzle_id TEXT NOT NULL,
        solved INTEGER NOT NULL, rating REAL, created REAL NOT NULL)''')
    return c

def load_doc(c, key, default):
    row = c.execute('SELECT value FROM documents WHERE key=?', (key,)).fetchone()
    return json.loads(row[0]) if row else default

def save_doc(c, key, value):
    c.execute('INSERT INTO documents VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
              (key, json.dumps(value)))

def get_rating(c):
    return load_doc(c, 'rating', {'glicko2': {'mu': 1500.0, 'phi': 350.0, 'sigma': 0.06}, 'count': 0, 'history': []})

# Glicko-2 update (canonical reference implementation: the `glicko2` package).
from glicko2 import Player as _GlickoPlayer

def glicko2_update(mu, phi, sigma, opponent_mu, result):
    """Return (new_mu, new_phi, new_sigma) in 1500-scale. `result` is 1/0.5/0."""
    p = _GlickoPlayer(float(mu), float(phi), float(sigma))
    p.update_player([float(opponent_mu)], [350.0], [float(result)])
    new_mu = p.rating
    new_phi = p.rd
    new_sigma = p.vol
    new_mu = max(400, min(2400, new_mu))
    new_phi = max(30, min(300, new_phi))
    return new_mu, new_phi, new_sigma

# ---------- routes ----------
@app.route('/')
def index():
    return send_file(STATIC / 'index.html')

@app.route('/static/<path:rel>')
def static_file(rel):
    safe = (STATIC / rel).resolve()
    if not str(safe).startswith(str(STATIC.resolve())) or not safe.is_file():
        abort(404)
    return send_file(safe)

@app.route('/api/health')
def health():
    return jsonify({'ok': True, 'service': 'chess-trainer', 'time': time.time()})

@app.route('/api/puzzles')
def puzzles():
    try:
        with open(ROOT / 'data' / 'puzzles.json') as f:
            return jsonify({'puzzles': json.load(f).get('puzzles', [])})
    except Exception:
        return jsonify({'puzzles': []})

@app.route('/api/education')
def education():
    try:
        with open(ROOT / 'data' / 'education.json') as f:
            return jsonify({'sections': json.load(f).get('sections', [])})
    except Exception:
        return jsonify({'sections': []})

@app.route('/api/rating', methods=['GET', 'POST'])
def rating():
    if request.method == 'GET':
        with db() as c:
            return jsonify(get_rating(c))
    body = request.get_json(silent=True) or {}
    with db() as c:
        rating = get_rating(c)
        rating.update(body)
        save_doc(c, 'rating', rating)
        return jsonify(rating)

@app.route('/api/games', methods=['GET', 'POST'])
def games():
    if request.method == 'GET':
        with db() as c:
            cur = c.execute('SELECT id, date, opponent, result, rating_after, rating_before, moves, fen FROM games ORDER BY date DESC LIMIT 100')
            cols = [d[0] for d in cur.description]
            rows = cur.fetchall()
            return jsonify({'games': [dict(zip(cols, r)) for r in rows]})
    body = request.get_json(silent=True) or {}
    result = body.get('result')
    if result not in ('win', 'loss', 'draw'):
        return jsonify({'error': 'result must be win/loss/draw'}), 400
    game_id = body.get('id')
    if not isinstance(game_id, str) or not re.fullmatch(r'[a-f0-9]{32}', game_id):
        return jsonify({'error': 'A valid game id is required'}), 400
    try:
        opp_mu = float(body.get('opponent_rating', 1500))
        moves = int(body.get('moves', 0))
        if not math.isfinite(opp_mu) or not 400 <= opp_mu <= 2400 or not 1 <= moves <= 10000:
            raise ValueError()
    except (ValueError, TypeError, OverflowError):
        return jsonify({'error': 'Invalid opponent rating or move count'}), 400
    with db() as c:
        # Serialize the duplicate check and rating update, even across concurrent retries.
        c.execute('BEGIN IMMEDIATE')
        existing = c.execute('SELECT result, fen FROM games WHERE id=?', (game_id,)).fetchone()
        if existing:
            if existing != (result, body.get('fen', '')):
                return jsonify({'error': 'Game id already recorded with a different result'}), 409
            return jsonify({'ok': True, 'id': game_id, 'rating': get_rating(c), 'duplicate': True})
        rating = get_rating(c)
        g2 = rating.get('glicko2', {'mu': 1500.0, 'phi': 350.0, 'sigma': 0.06})
        res = 1.0 if result == 'win' else (0.5 if result == 'draw' else 0.0)
        new_mu, new_phi, new_sigma = glicko2_update(g2['mu'], g2['phi'], g2['sigma'], opp_mu, res)
        rating_before = g2['mu']
        rating['glicko2'] = {'mu': new_mu, 'phi': new_phi, 'sigma': new_sigma}
        rating['count'] = rating.get('count', 0) + 1
        history = rating.get('history', [])
        today = time.strftime('%Y-%m-%d')
        history.append({'date': today, 'result': result, 'mu_before': rating_before, 'mu_after': new_mu})
        rating['history'] = history[-50:]
        save_doc(c, 'rating', rating)
        c.execute('INSERT INTO games (id, date, opponent, result, rating_after, rating_before, moves, fen) VALUES (?,?,?,?,?,?,?,?)',
                  (game_id, today, body.get('opponent', 'Stockfish'), result, new_mu, rating_before, moves, body.get('fen', '')))
        return jsonify({'ok': True, 'id': game_id, 'rating': rating, 'duplicate': False})

@app.route('/api/chat', methods=['POST'])
def chat_post():
    body = request.get_json(silent=True) or {}
    rid = body.get('id') or uuid.uuid4().hex
    try:
        with db() as c:
            agent_chat.enqueue(c, body.get('question'), rid, body.get('context', ''))
    except ValueError as error:
        return jsonify({'error': str(error)}), 400
    return jsonify({'id': rid, 'status': 'queued'}), 202

@app.route('/api/chat', methods=['GET'])
def chat_get():
    with db() as c:
        agent_chat.init(c)
        rows = c.execute("""SELECT id,question,answer,status,'legacy' AS source,created,updated FROM chat_messages
            UNION ALL SELECT id,question,answer,status,source,created,updated FROM chess_chat
            ORDER BY created DESC LIMIT 60""").fetchall()
        msgs = [dict(zip(('id', 'question', 'answer', 'status', 'source', 'created', 'updated'), r)) for r in reversed(rows)]
        return jsonify({'messages': msgs})

@app.route('/api/game', methods=['POST'])
def game_save():
    body = request.get_json(silent=True) or {}
    state = {
        'game_id': body.get('game_id'),
        'history': body.get('history', []),
        'view_index': body.get('view_index', 0),
        'level': body.get('level', 1),
        'orientation': body.get('orientation', 'w'),
        'saved_at': time.time(),
    }
    with db() as c:
        save_doc(c, 'active_game', state)
    return jsonify({'ok': True})

@app.route('/api/game', methods=['GET'])
def game_load():
    with db() as c:
        state = load_doc(c, 'active_game', None)
        if not state:
            return jsonify({'state': None})
        return jsonify({'state': state})

@app.route('/api/puzzle_attempts', methods=['POST'])
def puzzle_attempts_post():
    body = request.get_json(silent=True) or {}
    pid = body.get('puzzle_id')
    if not isinstance(pid, str):
        return jsonify({'error': 'puzzle_id required'}), 400
    with db() as c:
        c.execute('INSERT INTO puzzle_attempts (puzzle_id, solved, rating, created) VALUES (?,?,?,?)',
                  (pid, 1 if body.get('solved') else 0, body.get('rating'), time.time()))
        return jsonify({'ok': True})

@app.route('/api/puzzle_attempts', methods=['GET'])
def puzzle_attempts_get():
    with db() as c:
        rows = c.execute('SELECT puzzle_id, solved, rating, created FROM puzzle_attempts ORDER BY created DESC LIMIT 100').fetchall()
        return jsonify({'attempts': [dict(zip(('puzzle_id', 'solved', 'rating', 'created'), r)) for r in rows]})

if __name__ == '__main__':
    app.run(host=HOST, port=PORT, debug=False, threaded=True)
