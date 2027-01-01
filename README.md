# taobots

Personal rooms, bot duties, flows, Claude and OpenAI runtimes, Watcher, Curatao, Exportao, Digestao, Baotao, and Photao launch. This repo sits beside a sibling `chatao` checkout. Do not put these rooms back on the public Chatao server as seed data.

The public server keeps register, login, create bot, create room, invite, and flows. This desk is created **through that HTTP API** after the server is up. Boot does not write these rows.

## Layout

| Path | Role |
| --- | --- |
| `catalog/` | Room, bot duty, and flow files. Catalog ids (`bot_seed_*`, `room_seed_*`, `flow_seed_*`) are rewrite keys only. Each bot's `runtime:` frontmatter (`openai`, `agentao`, `claude`, `curatao`, `watcher`, `exportao`, `photao`) says which process start-desk launches; its room derives from catalog room membership and its workdir slug from the catalog id. |
| `scripts/provision.mjs` | Login or register, then reconcile the desk against the server (the DB is the source of truth; `desk-state.json` is only an id/token cache). Creates or adopts bots/flows/rooms as needed and rewrites the cache. |
| `.env.example` | Desk env template. Copy to gitignored `.env` in this repo. |
| `scripts/start-desk.sh` | Runs provision when needed, then starts the desk bots. Loads `$TAOBOTS_ROOT/.env`. |
| `claude-bot` | Local Claude Code runtime (`@taobots/claude-bot`). `src/index.ts` starts the bot; `src/claude.ts` calls Claude Code. |
| `openai-bot` | Local OpenAI-compatible stream runtime (`@taobots/openai-bot`). `src/index.ts` starts the bot; `src/openai.ts` calls the OpenAI-compatible API. |
| `watcher-bot` | Minutes screenshot intake. |
| `curatao-bot` | Mention-only archive filing from the Exportao work directory into the Curatao work directory. Depends on the local `claude-bot`. |
| `scripts/digestao-schedule.mjs` | Nightly Digestao trigger: start-desk launches it with the bots; at `DIGESTAO_TIME` (config block in `scripts/start-desk-impl.sh`: 19:00 local, `DIGESTAO=0` disables) it posts one @Digestao message in Robotao. No server cron, no catch-up. |
| `photao-bot` | Photo finding in the private Robotao room. Mention-only; calls agentao's `photo` model (Baotao calls `projects`), root-checks candidates against `PHOTAO_ROOT`, attaches mirrored `thumbnails/` previews, and only names originals — never uploads them. |
| `exportao-bot` | One Exportao in Specs, Design, Pulls, Devs, Minutes, and Salon. Watches those rooms and writes segment Markdown into this bot's work directory. No model. Export is Exportao's job, not a room setting. |

Per-bot model: catalog `model:` in `catalog/bots/*.md` seeds the Chatao database only when provision first creates the bot. After that the database value owns it. Edit it in the bot detail Model field; the next turn uses that value. Existing bots are never overwritten from the catalog. Every model bot uses only that database Model. An empty database Model fails clearly and does not invent a fallback. Start-desk does not set `OPENAI_MODEL`, `BAOTAO_OPENAI_MODEL`, or `PHOTAO_OPENAI_MODEL`.

Public Chatao still provides the server, client, protocol, and SDK. `DESK_CHATAO_ROOT` is written in `scripts/start-desk-impl.sh` as the sibling `../chatao` (shell/.env may override). Protocol and SDK still resolve from `file:../chatao/packages/*` until those packages are published. Build those packages from current chatao main, which includes `startBot`. The desk launches `claude-bot` and `openai-bot` from this repo.

Keep `chatao` and `taobots` as sibling checkouts:

```
parent/
  chatao/
  taobots/
```

## Run

1. Build protocol and sdk in chatao:

```bash
cd ../chatao
npm install
npm run build -w @chatao/protocol
npm run build -w @chatao/sdk
```

2. Then `npm install` in taobots:

```bash
cd ../taobots
npm install
```

3. Start chatao (`npm run bootstrap:local` in the chatao clone). That starts server + client only. First boot of the Chatao server uses `CHATAO_ADMIN_USERNAME` / `CHATAO_ADMIN_PASSWORD` when set. The desk login uses `DESK_ADMIN_USERNAME` / `DESK_ADMIN_PASSWORD` when set, otherwise the `admin` / `1234` pair written in the start-desk config block.

4. Then `bash scripts/start-desk.sh`. Unset `DESK_USERNAME` / `DESK_PASSWORD` use the admin env vars when set, otherwise the config-block pair:

```bash
bash scripts/start-desk.sh
```

`provision.mjs` logs in, or registers if the username is new. It does not use seed users or seed bot tokens. Every start reconciles against the server: it lists bots, rooms, and flows and validates `desk-state.json` against them, because the server DB is the source of truth and that file is only a cache of live ids and bot tokens (keep it private; tokens cannot be read back from the server). Cached ids that are still live are kept with their cached tokens. A stale cache (rebuilt DB) is repaired by recreating what is missing; a deleted cache is repaired by adopting the existing bots (matched by name and duty, so duplicate names still match correctly), rooms, and flows, and minting fresh bot tokens. Room membership and flow assignment are restored, and duties naming dead ids are patched. The run prints what it fixed, or that nothing needed fixing. `DESK_REPROVISION=1` ignores the cache and creates a whole new desk; use it only on a fresh database. Startup logs the health check, login and reconcile fixes, one line per bot, and failures. Passwords and bot tokens are not printed. Each bot process writes its name and, for model bots, the base URL, model, and whether a credential is set to each bot's workdir `logs/` under `$TAOBOT_HOME` (config block: `~/Taobots`). Watcher and Exportao print only their names. `start-desk.sh` prints that same startup line once on the terminal. API keys and auth tokens are not printed. When every desk bot has started, the script prints `READY` with the bot count.

Configuration has no defaults in bot code and no fallbacks. Standing desk values (URLs, key placeholders, timing, paths) are written explicitly in the config block of `scripts/start-desk-impl.sh` — the one visible place each value is set. Shell and `.env` values win over that block; copy `.env.example` to `.env` to override per machine. Home and company differ; change the script or `.env` when the company URL or token differs. A required value missing everywhere fails fast, naming the variable. The model is per bot and lives only in the database. Each bot package also has its own `.env.example`. `start-desk.sh` loads `$TAOBOTS_ROOT/.env` (config block: this repo root). It does not load `../chatao/.env`. Variables already set in the shell win over the file. The script logs that the taobots `.env` was loaded, or that none was found, and does not print values. `.env` stays gitignored.

Baotao has its own OpenAI-compatible endpoint (`BAOTAO_OPENAI_BASE_URL` and `BAOTAO_OPENAI_API_KEY`, config block: agentao on `127.0.0.1:8325`); Photao likewise (`PHOTAO_OPENAI_BASE_URL`, `PHOTAO_OPENAI_API_KEY`, `PHOTAO_ROOT`, and `PHOTAO_THUMBNAILS_ROOT`, config block: same agentao, its own key — never inherited from Baotao). Each bot's model is its database Model. Curatao and the Claude seats use the same Claude runner. The local desk fills `ANTHROPIC_BASE_URL=http://127.0.0.1:11434` and `ANTHROPIC_AUTH_TOKEN=ollama` when those names and the credential are unset. A non-empty shell or repo-root `.env` value wins. The company Mac sets the override in `.env` before start. A hand start of `claude-bot` with neither a stored login nor those env names still fails fast. The Claude model is the database value, not an env var. Duty stays on the chatao server. Timeout, tools, workdir, API key, and CLI path stay in the bot process. Chat replies go through `startBot` from `@chatao/sdk`.

## API sequence

`provision.mjs` uses only:

- `POST /api/auth/login` or `POST /api/auth/register`
- `GET /api/bots`, `GET /api/rooms`, `GET /api/flows` to validate the cache against the server
- `POST /api/bots` for missing bots, `POST /api/bots/:id/tokens` to mint a token for a kept or adopted bot whose token is not in the cache, then `PATCH /api/bots/:id` so duties name the live bot ids
- `POST /api/flows` with graph node ids remapped to those live ids, `PATCH /api/flows/:id` when a surviving flow's graph names dead bots
- `POST /api/rooms` for missing rooms
- `POST /api/rooms/:id/bots` for each missing member
- `PATCH /api/rooms/:id` to assign a flow
