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
| `scripts/digestao-schedule.mjs` | Nightly Digestao trigger: start-desk launches it with the bots; at `DIGESTAO_TIME` (default 19:00 local, `DIGESTAO=0` disables) it posts one @Digestao message in Robotao. No server cron, no catch-up. |
| `photao-bot` | Photo finding in the private Robotao room. Mention-only; calls agentao's `photo` model (Baotao calls `projects`), root-checks candidates against `PHOTAO_ROOT`, attaches mirrored `thumbnails/` previews, and only names originals — never uploads them. |
| `exportao-bot` | One Exportao in Specs, Design, Pulls, Devs, Minutes, and Salon. Watches those rooms and writes segment Markdown into this bot's work directory. No model. Export is Exportao's job, not a room setting. |

Per-bot model: the DB bot definition owns it — edit in the bot detail dialog (empty = default), applied next turn without restart. Optional `model: <name>` in `catalog/bots/*.md` frontmatter only seeds the DB value when provision creates the bot; existing bots are never overwritten. Precedence per turn: DB model > catalog seed env (`CHATAO_BOT_MODEL`) > group env (`ANTHROPIC_MODEL`/`OPENAI_MODEL`) > default (Claude: no `--model` flag, CLI default; bot registers `default`, never a guessed name).

Public Chatao still provides the server, client, protocol, and SDK. `CHATAO_ROOT` defaults to `../chatao`. Protocol and SDK still resolve from `file:../chatao/packages/*` until those packages are published. Build those packages from current chatao main, which includes `startBot`. The desk launches `claude-bot` and `openai-bot` from this repo.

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

3. Start chatao (`npm run bootstrap:local` in the chatao clone). That starts server + client only. First boot uses `CHATAO_ADMIN_USERNAME` / `CHATAO_ADMIN_PASSWORD` when set, otherwise local default `admin` / `1234`.

4. Then `bash scripts/start-desk.sh`. Unset `CHATAO_USERNAME` / `CHATAO_PASSWORD` use the admin env vars when set, otherwise the same local default:

```bash
bash scripts/start-desk.sh
```

`provision.mjs` logs in, or registers if the username is new. It does not use seed users or seed bot tokens. Every start reconciles against the server: it lists bots, rooms, and flows and validates `desk-state.json` against them, because the server DB is the source of truth and that file is only a cache of live ids and bot tokens (keep it private; tokens cannot be read back from the server). Cached ids that are still live are kept with their cached tokens. A stale cache (rebuilt DB) is repaired by recreating what is missing; a deleted cache is repaired by adopting the existing bots (matched by name and duty, so duplicate names still match correctly), rooms, and flows, and minting fresh bot tokens. Room membership and flow assignment are restored, and duties naming dead ids are patched. The run prints what it fixed, or that nothing needed fixing. `CHATAO_DESK_REPROVISION=1` ignores the cache and creates a whole new desk; use it only on a fresh database. Startup logs the health check, login and reconcile fixes, one line per bot, and failures. Passwords and bot tokens are not printed. Each bot process writes its name and, for model bots, the base URL, model, and whether a credential is set to `$TAOBOT_HOME/logs` (default `~/Taobots/logs`). Watcher and Exportao print only their names. `start-desk.sh` prints that same startup line once on the terminal. API keys and auth tokens are not printed. When every desk bot has started, the script prints `READY` with the bot count.

A fresh clone starts with `bash scripts/start-desk.sh` and no `.env`. Copy `.env.example` to `.env` only to override a default. Each bot package also has its own `.env.example`. `start-desk.sh` loads `$TAOBOTS_ROOT/.env` (default: this repo root). It does not load `../chatao/.env`. Variables already set in the shell win over the file. After load, desk bots see `CHATAO_URL`, `OPENAI_*`, `ANTHROPIC_*`, `BAOTAO_OPENAI_*`, and the admin vars from that file. The script logs that the taobots `.env` was loaded, or that none was found, and does not print values. `CHATAO_ROOT` still defaults to `../chatao` for the SDK. `.env` stays gitignored.

Baotao still needs its own OpenAI-compatible endpoint (`BAOTAO_OPENAI_*`, default agentao on `127.0.0.1:8325`); Photao likewise (`PHOTAO_OPENAI_*` + `PHOTAO_ROOT`, same agentao default, model `photo`). Curatao and the Claude seats use the same Claude runner. When `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_MODEL` are unset and Claude Code has no stored login, that runner defaults them to `http://127.0.0.1:11434`, `ollama`, empty, and `qwen3`. A written value overrides the matching default. If Claude Code already has a stored login, those unset names stay unset so the login is used. A company machine with no `.env` keeps that login. Duty stays on the chatao server. Model, timeout, tools, workdir, API key, and CLI path stay in the bot process. Chat replies go through `startBot` from `@chatao/sdk`.

## API sequence

`provision.mjs` uses only:

- `POST /api/auth/login` or `POST /api/auth/register`
- `GET /api/bots`, `GET /api/rooms`, `GET /api/flows` to validate the cache against the server
- `POST /api/bots` for missing bots, `POST /api/bots/:id/tokens` to mint a token for a kept or adopted bot whose token is not in the cache, then `PATCH /api/bots/:id` so duties name the live bot ids
- `POST /api/flows` with graph node ids remapped to those live ids, `PATCH /api/flows/:id` when a surviving flow's graph names dead bots
- `POST /api/rooms` for missing rooms
- `POST /api/rooms/:id/bots` for each missing member
- `PATCH /api/rooms/:id` to assign a flow
