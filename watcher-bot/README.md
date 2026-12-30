# Watcher bot (`@chatao/watcher-bot`)

Thin sensor for Minutes. Watcher watches a folder; new meeting-caption screenshots are batched after a 1s quiet period, uploaded as room attachments, and handed to Reader with one hint message carrying the attachmentIds and no file paths.

Layout:

- `src/index.ts` — `startBot({ duty, reply, start })`
- `src/watcher.ts` — duty, screenshot `start()`, and the mention status reply

Chat replies go through `startBot`. Screenshot handoff is the extra `start()` behavior. Watcher runs no model.

Copy [`.env.example`](.env.example).

## Screenshot folder

Always `<bot workdir>/screenshots`. The bot relies on its workdir only; there is no env or config-file override.

First run baselines screenshots already in the folder. `WATCHER_PROCESS_EXISTING=1` hands the backlog to Reader instead. Mention `@Watcher` in Minutes for a status report.

## Env

| Variable | Required | Notes |
| --- | --- | --- |
| `CHATAO_BOT_TOKEN` | to post | Token from desk provision. Unset = batches stay pending. |
| `CHATAO_ROOM_ID` | yes | Minutes room id from provision. |
| `CHATAO_READER_ID` | to post | Live Reader bot id from provision. |
| `CLAUDE_WORKDIR` | yes | Start-desk sets `~/Taobots/taobot_watcher`. |
| `CHATAO_URL` | yes | HTTP origin. Start-desk config block sets `http://127.0.0.1:8787`. WebSocket URL is derived. |
| `WATCHER_QUIET_MS` / `WATCHER_SCAN_MS` | yes | Start-desk config block sets 1000 / 1000. |
| `WATCHER_PROCESS_EXISTING` | no | `1` = hand pre-existing screenshots to Reader on first run. |

## Run

```bash
bash scripts/start-desk.sh
npm test -w @chatao/watcher-bot
```
