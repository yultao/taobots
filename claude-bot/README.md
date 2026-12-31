# Claude Code bot (`@taobots/claude-bot`)

Desk runtime that wraps the local **Claude Code CLI** (`claude`) as a Chatao participant.

Layout:

- `src/index.ts` — `startBot({ duty, reply, runtime, workdir })`
- `src/claude.ts` — duty string and the Claude Code call
- Attachments are SDK mechanics: `startBot({ workdir })` downloads inbound files into `<workdir>/attachments/` (`turn.attachmentContext` names them for Claude's Read tool) and uploads media path lines in the reply

The SDK decides whether to reply, queues the turn, and sends. Duty stays on the server: this bot leaves `duty` empty so the server row is used. The Claude CLI reads `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN`. With a stored Claude Code login those names stay unset so the login is used; without one the URL and a credential are required in `.env` and the bot fails fast naming any that are missing. The model is the database value on the turn, passed as `--model` when set. An empty database model does not invent a fallback and does not pass `--model`. No defaults, no fallbacks. CLI path, workdir, timeout, and tools stay in `CLAUDE_*`. Empty output stays silent.

### Live thinking body

Partial **thinking** chrome only updates when Claude Code’s `stream-json` feed includes Anthropic-style thinking frames. A gateway or local model behind `ANTHROPIC_BASE_URL` may omit thinking tokens and produce text / tool frames only.

Copy [`.env.example`](.env.example) to set required values or override the start-desk config block. `scripts/start-desk.sh` starts this runtime with desk bot tokens.

## Prerequisite

Install the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) so `claude` is on `PATH` (or set `CLAUDE_BIN`). Without the binary, the process still starts in mock mode.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from `POST /api/bots` (shown once) |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined |
| `CHATAO_URL` | yes | HTTP origin. Start-desk config block sets `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `ANTHROPIC_BASE_URL` | no login: yes | API endpoint the Claude CLI reads. Required in `.env` when Claude Code has no stored login |
| `ANTHROPIC_API_KEY` | one of key/token | API key the Claude CLI reads |
| `ANTHROPIC_AUTH_TOKEN` | one of key/token | Bearer token the Claude CLI reads (local Ollama: `ollama`) |
| `CLAUDE_BIN` | yes | Claude CLI binary. Start-desk config block sets `claude` |
| `CLAUDE_WORKDIR` | no | Child `cwd`. Prefer a per-bot dir such as `$HOME/Taobots/taobot_<slug>` |
| `CLAUDE_STREAM=1` | no | Stream thinking, status, and tool events |
| `CLAUDE_TIMEOUT_MS` | yes | Kill hung child. Start-desk config block sets `600000` |
| `CLAUDE_ALLOWED_TOOLS` | no | Space/comma list → `--allowedTools` |
| `CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1` | no | Bypass tool prompts. Use only in an isolated sandbox |
| `CLAUDE_MOCK=1` | no | Force offline mock |

## Run

```bash
CHATAO_BOT_TOKEN=chtb_… \
CLAUDE_STREAM=1 \
npm start -w @taobots/claude-bot
```

A stored login is kept when the Anthropic URL and credential names stay unset. Without a stored login those names are required. The model is the database value on the turn.
