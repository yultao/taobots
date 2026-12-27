# Claude Code bot (`@taobots/claude-bot`)

Desk runtime that wraps the local **Claude Code CLI** (`claude`) as a Chatao participant.

Layout:

- `src/index.ts` — `startBot({ duty, reply, runtime, workdir })`
- `src/claude.ts` — duty string and the Claude Code call
- Attachments are SDK mechanics: `startBot({ workdir })` downloads inbound files into `<workdir>/attachments/` (`turn.attachmentContext` names them for Claude's Read tool) and uploads media path lines in the reply

The SDK decides whether to reply, queues the turn, and sends. Duty stays on the server: this bot leaves `duty` empty so the server row is used. The Claude CLI reads `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_MODEL`. When those names are unset and Claude Code has no stored login, this bot defaults them to `http://127.0.0.1:11434`, empty, `ollama`, and `qwen3`. A written value overrides the matching default. If Claude Code already has a stored login, unset names stay unset so that login is used. A `.env` is only needed to override. CLI path, workdir, timeout, and tools stay in `CLAUDE_*`. Empty output stays silent.

### Live thinking body

Partial **thinking** chrome only updates when Claude Code’s `stream-json` feed includes Anthropic-style thinking frames. A gateway or local model behind `ANTHROPIC_BASE_URL` may omit thinking tokens and produce text / tool frames only.

Copy [`.env.example`](.env.example) only to override a default. `scripts/start-desk.sh` starts this runtime with desk bot tokens.

## Prerequisite

Install the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) so `claude` is on `PATH` (or set `CLAUDE_BIN`). Without the binary, the process still starts in mock mode.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | yes | Token from `POST /api/bots` (shown once) |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined |
| `CHATAO_URL` | no | HTTP origin. Default `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `ANTHROPIC_BASE_URL` | no | API endpoint the Claude CLI reads. Default `http://127.0.0.1:11434` when unset and Claude Code has no stored login |
| `ANTHROPIC_API_KEY` | no | API key the Claude CLI reads. Default empty with the local Ollama defaults |
| `ANTHROPIC_AUTH_TOKEN` | no | Bearer token the Claude CLI reads. Default `ollama` when unset and Claude Code has no stored login |
| `ANTHROPIC_MODEL` | no | Model name the Claude CLI reads. Default `qwen3` when unset and Claude Code has no stored login |
| `CLAUDE_BIN` | no | Default `claude` |
| `CLAUDE_WORKDIR` | no | Child `cwd`. Prefer a per-bot dir such as `$HOME/Taobots/taobot_<slug>` |
| `CLAUDE_STREAM=1` | no | Stream thinking, status, and tool events |
| `CLAUDE_TIMEOUT_MS` | no | Kill hung child (default `600000`) |
| `CLAUDE_ALLOWED_TOOLS` | no | Space/comma list → `--allowedTools` |
| `CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1` | no | Bypass tool prompts. Use only in an isolated sandbox |
| `CLAUDE_MOCK=1` | no | Force offline mock |

## Run

```bash
CHATAO_BOT_TOKEN=chtb_… \
CLAUDE_STREAM=1 \
npm start -w @taobots/claude-bot
```

Unset Anthropic names use local Ollama (`http://127.0.0.1:11434`, token `ollama`, empty API key, model `qwen3`) when Claude Code has no stored login. A stored login is kept when those names stay unset.
