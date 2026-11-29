# Chess Trainer

Run `.venv/bin/python3 server.py`. The site uses SQLite in `~/.local/share/chess-trainer/` (override with `CHESS_DATA_DIR`) and a browser-side Stockfish engine.

## Chess Telegram bridge

The dedicated Chess Telegram group routes to the `chess` Hermes profile. Its `chess-workspace` plugin links to `hermes_plugin/` in this checkout and is enabled only for that profile with `allow_gateway_injection: true`. Plugin settings specify the group and Colin's user ID, chat name, workspace path and SQLite database. Reload that profile's plugins after changing the plugin or configuration.

Website questions are queued with the board position and claimed once by the gateway; questions and replies appear on the site and in the group. Text sent by Colin to the group also appears on the site. Messages have persistent IDs; a dispatch with an uncertain outcome is not silently retried. If a message remains pending, check the group and gateway before sending it again. Existing direct-chat history remains visible. Game context is a snapshot at the time the website question is sent; Telegram questions do not include a board snapshot.
