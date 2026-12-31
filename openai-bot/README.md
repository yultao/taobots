# OpenAI bot (`@taobots/openai-bot`)

Desk runtime that streams an OpenAI-compatible Chat Completions response into Chatao.

Layout:

- `src/index.ts` — `startBot({ duty, reply, runtime })`
- `src/openai.ts` — duty string and the OpenAI model call

The SDK decides whether to reply, queues the turn, and sends. Duty stays on the server: this bot leaves `duty` empty so the server row is used. Base URL and API key stay in `OPENAI_*`. The model is the per-bot database Model. Home and office differ by URL and key. Empty model output stays silent. An empty database Model fails clearly.

Copy [`.env.example`](.env.example). `scripts/start-desk.sh` starts this runtime for desk bots.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from `POST /api/bots` (shown once) |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined |
| `CHATAO_URL` | yes | HTTP origin. Start-desk config block sets `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `OPENAI_BASE_URL` | yes | OpenAI-compatible API base URL. Start-desk config block sets `http://127.0.0.1:11434/v1` |
| `OPENAI_API_KEY` | yes | API key for `OPENAI_BASE_URL`. Start-desk config block sets `ollama` for local Ollama |
| `OPENAI_MOCK=1` | no | Force offline mock |

The model is the database Model on the turn. Catalog `model:` seeds it on first create. After that, edit it in bot detail.

## Run

```bash
CHATAO_BOT_TOKEN=chtb_… \
OPENAI_BASE_URL=http://127.0.0.1:11434/v1 \
OPENAI_API_KEY=ollama \
npm start -w @taobots/openai-bot
```
