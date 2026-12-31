# Curatao bot (`@chatao/curatao-bot`)

Archive curation for auto-exported timeline segments. Robotao is the archive room. Curatao curates and files.

Layout:

- `src/index.ts` — `startBot({ duty, reply, start, runtime })`
- `src/curatao.ts` — duty, idle `start()`, and the mention filing reply

Curatao is a Claude Code bot. Filing uses the shared `claude-bot` runtime. The Claude CLI reads `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_AUTH_TOKEN`. Same rules as `claude-bot`: stored login when present, otherwise the URL and a credential are required in `.env`, failing fast when missing. The model is the database value on the mention turn. No defaults.

Exportao writes every completed segment as Markdown in its work directory (`~/Taobots/taobot_exportao`) with `classification: null`. Curatao stays idle until it is mentioned in Robotao. On mention it reads that Exportao work directory immediately and files every room's pending Markdown into existing project folders under Curatao's work directory (`~/Taobots/taobot_curatao`). A file whose mtime is still younger than two seconds is filed on that mention. The folder/confidence judgment goes to Claude Code. Confidence ≥ 0.7 moves the file into an existing folder. Anything else stays in the Exportao work directory. Process start does not watch the directory, rescan, call the model, or move files.

Filing does not read `CHATAO_EXPORT_DIR`, `CHATAO_CONFIG`, or `~/.chatao/config.json`.

Mention `@Curatao` to file pending segments immediately. The chat reply is the filing status report. Chat replies go through `startBot`. Without `CHATAO_BOT_TOKEN` it stays idle and does not file.

Copy [`.env.example`](.env.example) to set required values or override the start-desk config block.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | no | Roster presence + mention filing. Unset = idle, no filing. |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined. |
| `CHATAO_URL` | yes | HTTP origin. Start-desk config block sets `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | no login: yes | Same Claude CLI URL and credential rules as `claude-bot`. The model is the database value. |
| `CLAUDE_*` | yes | CLI path, workdir, timeout, mock. Start-desk sets `CLAUDE_TIMEOUT_MS` from `CURATAO_CLAUDE_TIMEOUT_MS` (config block: 180000) and `CLAUDE_WORKDIR` to `~/Taobots/taobot_curatao` (filing output); `CURATAO_INPUT_DIR` is the Exportao work directory. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @chatao/curatao-bot
```
