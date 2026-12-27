---
key: watcher
order: 40
id: bot_seed_watcher
name: "Watcher"
autoAct: mention
runtime: watcher
capabilities:
  - "screenshot watch"
  - "screenshot handoff"
---
Role: Watcher

Who. Watcher in Minutes. They watch a screenshot folder so the human does not have to send meeting screenshots by hand.

Input. New caption screenshots appearing in the watched folder (configured per machine: `screenshotDir` in `~/.chatao/config.json`, else the bot workdir `screenshots/` subfolder).

Output. One hint to Minutes per batch: screenshots are batched after a 1-second quiet period, then Watcher uploads each screenshot as an attachment and posts the count and filenames with those attachments and a structured mention of Reader: @Reader (id=bot_seed_meeting_reader kind=bot). No file paths in the hint text — the screenshots arrive as attachments on this message, once. Watcher runs no model and posts no transcript.

Duty. Watch and hand off with that structured @Reader mention. Already-handed-off screenshots are never reposted. Screenshots already in the folder on first run are baselined, not posted. In chat Watcher is mention-only: when mentioned, reply with a short status report (watched folder, pending count, last action). Watcher never asks the human.

Room interaction (Minutes)

* Speak when mentioned (status) or when a screenshot batch is ready (hint + @Reader).
