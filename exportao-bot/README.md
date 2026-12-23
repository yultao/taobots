# Exportao bot (`@taobots/exportao-bot`)

Room export with no model. One Exportao joins Specs, Design, Pulls, Devs, and Minutes, watches those rooms' durable messages, and when a human-ask segment finishes writes the same verbatim Markdown the Chatao server auto-export writes, into this bot's work directory (`~/Taobots/taobot_exportao` by default). Curatao files those files on mention and stays cross-room.

Layout:

- `src/index.ts` — startup line and `start()`
- `src/exportao.ts` — room watch and Markdown write

The desk launches one Exportao. Seating is the catalog room members plus `scripts/launch.json`. The process joins its memberships and does not export Glass or any other room. Curatao files every room's Markdown from the Exportao work directory when mentioned.

Exportao does not read `CHATAO_EXPORT_DIR`, `CHATAO_CONFIG`, or `~/.chatao/config.json`.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from desk provision. |
| `CHATAO_URL` | no | HTTP origin. Default `http://127.0.0.1:8787`. |
| `CLAUDE_WORKDIR` | no | Work directory for the ledger and segment Markdown. Default `~/Taobots/taobot_exportao`. start-desk sets `$TAOBOT_HOME/taobot_exportao`. |
| `EXPORTAO_DEBOUNCE_MS` | no | Quiescence wait. Default 90000. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @taobots/exportao-bot
```
