# Claude Code bot (`@taobots/claude-bot`)

Desk runtime that wraps the local **Claude Code CLI** (`claude`) as a Chatao participant.

Layout:

- `src/index.ts` — `startBot({ duty, reply, runtime })`
- `src/claude.ts` — duty string and the Claude Code call

The SDK decides whether to reply, queues the turn, and sends. Duty stays on the server: this bot leaves `duty` empty so the server row is used. The Claude CLI reads `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_MODEL`. Home and office differ only by those values. CLI path, workdir, timeout, and tools stay in `CLAUDE_*`. Empty output stays silent.

### Live thinking body

Partial **thinking** chrome only updates when Claude Code’s `stream-json` feed includes Anthropic-style thinking frames. A gateway or local model behind `ANTHROPIC_BASE_URL` may omit thinking tokens and produce text / tool frames only.

Copy [`.env.example`](.env.example). `scripts/start-desk.sh` starts this runtime with desk bot tokens.

## Prerequisite

Install the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) so `claude` is on `PATH` (or set `CLAUDE_BIN` / `CLAUDE_CODE_BIN`). Without the binary, the process still starts in mock mode.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from `POST /api/bots` (shown once) |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined |
| `CHATAO_WS_URL` | no | Default `ws://127.0.0.1:8787/ws` |
| `CHATAO_URL` | no | HTTP origin (derived from WS URL if unset) |
| `ANTHROPIC_BASE_URL` | no | API endpoint the Claude CLI reads. Change this URL for home vs office |
| `ANTHROPIC_API_KEY` | no | API key the Claude CLI reads |
| `ANTHROPIC_AUTH_TOKEN` | no | Bearer token the Claude CLI reads |
| `ANTHROPIC_MODEL` | no | Model name the Claude CLI reads |
| `CLAUDE_BIN` / `CLAUDE_CODE_BIN` | no | Default `claude` |
| `CLAUDE_WORKDIR` / `CHATAO_WORKDIR` | no | Child `cwd`. Prefer a per-bot dir such as `$HOME/Taobots/taobot_<slug>` |
| `CLAUDE_STREAM=1` | no | Stream thinking, status, and tool events |
| `CLAUDE_TIMEOUT_MS` | no | Kill hung child (default `600000`) |
| `CLAUDE_ALLOWED_TOOLS` | no | Space/comma list → `--allowedTools` |
| `CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1` | no | Bypass tool prompts. Use only in an isolated sandbox |
| `CLAUDE_MOCK=1` | no | Force offline mock |

## Run

```bash
CHATAO_BOT_TOKEN=chtb_… \
ANTHROPIC_BASE_URL=https://api.anthropic.com \
ANTHROPIC_API_KEY=… \
CLAUDE_STREAM=1 \
npm start -w @taobots/claude-bot
```

A different home or office endpoint is the same command with a different `ANTHROPIC_BASE_URL` and matching credentials.
