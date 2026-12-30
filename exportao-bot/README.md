# Exportao bot (`@taobots/exportao-bot`)

Room export with no model. One Exportao joins Specs, Design, Pulls, Devs, Minutes, and Salon, watches those rooms' durable messages, and when a human-ask segment finishes writes verbatim Markdown of that segment into this bot's work directory. Export is this bot's job, not a server room setting.

Layout:

- `src/index.ts` — startup line and `start()`
- `src/exportao.ts` — room watch and Markdown write

The desk launches one Exportao from its catalog `runtime: exportao` frontmatter. Seating is the catalog room members. The process joins its memberships and does not export Glass or any other room.

Exportao does not read `CHATAO_EXPORT_DIR`, `CHATAO_CONFIG`, or `~/.chatao/config.json`.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from desk provision. |
| `CHATAO_URL` | yes | HTTP origin. Start-desk config block sets `http://127.0.0.1:8787`. |
| `CLAUDE_WORKDIR` | no | Work directory for the ledger and segment Markdown. start-desk sets this bot's work directory. |
| `EXPORTAO_DEBOUNCE_MS` | yes | Quiescence wait. Start-desk config block sets 90000. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @taobots/exportao-bot
```
