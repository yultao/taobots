# Exportao bot (`@taobots/exportao-bot`)

Room export with no model. Each Exportao seat joins only its own room, watches that room's durable messages, and when a human-ask segment finishes writes the same verbatim Markdown the Chatao server auto-export writes, into `<exportDir>/_inbox`. Curatao files those files and stays cross-room.

Layout:

- `src/index.ts` — startup line and `start()`
- `src/exportao.ts` — room watch and Markdown write

The desk launches one Exportao seat for Specs, Design, Pulls, Devs, and Minutes. Seating is the catalog room members plus `scripts/launch.json` `roomForBot`. A seat never exports another room. Curatao still files every room's `_inbox` Markdown.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from desk provision. |
| `CHATAO_ROOM_ID` | yes | The one room this seat exports. |
| `CHATAO_URL` | no | HTTP origin. Default `http://127.0.0.1:8787`. |
| `CHATAO_EXPORT_DIR` / `CHATAO_CONFIG` | no | Export dir resolved like Curatao. |
| `CLAUDE_WORKDIR` | no | Ledger workdir. start-desk sets a per-seat folder. |
| `EXPORTAO_DEBOUNCE_MS` | no | Quiescence wait. Default 90000. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @taobots/exportao-bot
```
