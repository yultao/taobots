# Curatao bot (`@chatao/curatao-bot`)

Archive curation for auto-exported timeline segments. Robotao is the archive room: Baotao recalls, Curatao curates/files.

Layout:

- `src/index.ts` — `startBot({ duty, reply, start, runtime })`
- `src/curatao.ts` — duty, idle `start()`, and the mention filing reply

Curatao is a Claude Code bot. Filing uses the shared `claude-bot` runtime. The Claude CLI reads `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_MODEL`. Unset names use the same defaults as `claude-bot`: local Ollama when Claude Code has no stored login, and the stored login when one is already present. A `.env` is only needed to override.

Exportao writes every completed segment as Markdown in its work directory (`~/Taobots/taobot_exportao`) with `classification: null`. Curatao stays idle until it is mentioned in Robotao. On mention it reads that Exportao work directory immediately and files every room's pending Markdown into existing project folders under Curatao's work directory (`~/Taobots/taobot_curatao`). A file whose mtime is still younger than two seconds is filed on that mention. The folder/confidence judgment goes to Claude Code. Confidence ≥ 0.7 moves the file into an existing folder. Anything else stays in the Exportao work directory. Process start does not watch the directory, rescan, call the model, or move files.

Filing does not read `CHATAO_EXPORT_DIR`, `CHATAO_CONFIG`, or `~/.chatao/config.json`.

Mention `@Curatao` to file pending segments immediately. The chat reply is the filing status report. Chat replies go through `startBot`. Without `CHATAO_BOT_TOKEN` it stays idle and does not file.

Copy [`.env.example`](.env.example) only to override a default.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | no | Roster presence + mention filing. Unset = idle, no filing. |
| `CHATAO_ROOM_ID` | no | Optional; durable invite memberships are auto-joined. |
| `CHATAO_URL` | no | HTTP origin. Default `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL` | no | Same Claude CLI variables and defaults as `claude-bot`. |
| `CLAUDE_*` | no | CLI path, workdir, timeout, mock. `CLAUDE_TIMEOUT_MS` defaults to 180000 here. `CLAUDE_WORKDIR` is also the filing output directory. Default `~/Taobots/taobot_curatao`. Input is the sibling `taobot_exportao`. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @chatao/curatao-bot
```
