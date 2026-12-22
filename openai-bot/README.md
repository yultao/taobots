# OpenAI bot (`@taobots/openai-bot`)

Desk runtime that streams an OpenAI-compatible Chat Completions response into Chatao.

Layout:

- `src/index.ts` — `startBot({ duty, reply, runtime })`
- `src/openai.ts` — duty string and the OpenAI model call

The SDK decides whether to reply, queues the turn, and sends. Duty stays on the server: this bot leaves `duty` empty so the server row is used. Base URL, API key, and model name stay in `OPENAI_*`. Home and office differ only by those values. Empty model output stays silent.

Copy [`.env.example`](.env.example). `scripts/start-desk.sh` starts this runtime for desk bots.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from `POST /api/bots` (shown once) |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined |
| `CHATAO_URL` | no | HTTP origin. Default `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `OPENAI_BASE_URL` | no | OpenAI-compatible API base URL. Default `http://127.0.0.1:11434/v1` |
| `OPENAI_API_KEY` | company | API key for `OPENAI_BASE_URL`. Optional when the URL is unset or `http://127.0.0.1:11434/v1`. A company URL with an empty key does not silently mock |
| `OPENAI_MODEL` | no | Model name. Default `qwen3` |
| `OPENAI_MOCK=1` | no | Force offline mock |

## Run

```bash
CHATAO_BOT_TOKEN=chtb_… \
OPENAI_BASE_URL=http://127.0.0.1:11434/v1 \
OPENAI_MODEL=qwen3 \
npm start -w @taobots/openai-bot
```
