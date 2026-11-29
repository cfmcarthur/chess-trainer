"""Persistent inbox shared between Chess Trainer and the Hermes gateway."""
import re
import time

MARKER = re.compile(r'\[Chess #([a-f0-9]{32})\]')

def init(c):
    c.execute('''CREATE TABLE IF NOT EXISTS chess_chat
        (id TEXT PRIMARY KEY, question TEXT NOT NULL, context TEXT NOT NULL DEFAULT '',
         answer TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
         source TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL)''')

def enqueue(c, question, request_id, context='', source='website'):
    if not isinstance(question, str) or not 0 < len(question.strip()) <= 4000:
        raise ValueError('Write a message of up to 4,000 characters.')
    if not isinstance(request_id, str) or not re.fullmatch(r'[a-f0-9]{32}', request_id):
        raise ValueError('Invalid message identifier.')
    if not isinstance(context, str) or len(context) > 2000:
        raise ValueError('Invalid game context.')
    init(c)
    c.execute('BEGIN IMMEDIATE')
    existing = c.execute('SELECT question, context FROM chess_chat WHERE id=?', (request_id,)).fetchone()
    if existing:
        if existing != (question.strip(), context):
            raise ValueError('Message identifier already used.')
        return
    if c.execute("SELECT count(*) FROM chess_chat WHERE status IN ('queued','dispatching','working') AND created>?", (time.time()-1800,)).fetchone()[0] >= 8:
        raise ValueError('Several messages are pending. Please wait for a reply.')
    now = time.time()
    c.execute('INSERT INTO chess_chat(id,question,context,source,created,updated) VALUES(?,?,?,?,?,?)', (request_id,question.strip(),context,source,now,now))

def claim(c):
    init(c)
    c.execute('BEGIN IMMEDIATE')
    row = c.execute("SELECT id,question FROM chess_chat WHERE status='queued' ORDER BY created LIMIT 1").fetchone()
    if row:
        c.execute("UPDATE chess_chat SET status='dispatching',updated=? WHERE id=?", (time.time(),row[0]))
    return row

def update(c, rid, status, answer=''):
    c.execute("UPDATE chess_chat SET status=?,answer=CASE WHEN ?!='' THEN ? ELSE answer END,updated=? WHERE id=?", (status,answer,answer,time.time(),rid))

def marker(rid):
    return f'[Chess #{rid}]'
