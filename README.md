# taobots

Personal rooms, bot duties, flows, Claude and OpenAI runtimes, Watcher, Curatao, Exportao, and Baotao launch. This repo sits beside a sibling `chatao` checkout. Do not put these rooms back on the public Chatao server as seed data.

The public server keeps register, login, create bot, create room, invite, and flows. This desk is created **through that HTTP API** after the server is up. Boot does not write these rows.

## Layout

| Path | Role |
| --- | --- |
| `catalog/` | Room, bot duty, and flow files. Catalog ids (`bot_seed_*`, `room_seed_*`, `flow_seed_*`) are rewrite keys only. |
| `scripts/provision.mjs` | Login or register, then `POST /api/bots`, `POST /api/flows`, `POST /api/rooms`, invite, assign flow. Writes `desk-state.json` with live ids and tokens. |
| `.env.example` | Desk env template. Copy to gitignored `.env` in this repo. |
| `scripts/start-desk.sh` | Runs provision when needed, then starts the desk bots. Loads `$TAOBOTS_ROOT/.env`. |
| `scripts/launch.json` | Which runtime starts each catalog bot. |
| `claude-bot` | Local Claude Code runtime (`@taobots/claude-bot`). `src/index.ts` starts the bot; `src/claude.ts` calls Claude Code. |
| `openai-bot` | Local OpenAI-compatible stream runtime (`@taobots/openai-bot`). `src/index.ts` starts the bot; `src/openai.ts` calls the OpenAI-compatible API. |
| `watcher-bot` | Minutes screenshot intake. |
| `curatao-bot` | Mention-only archive filing from the Exportao work directory into the Curatao work directory. Depends on the local `claude-bot`. |
| `exportao-bot` | One Exportao in Specs, Design, Pulls, Devs, and Minutes. Watches those rooms and writes segment Markdown into `~/Taobots/taobot_exportao`. No model. |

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

`provision.mjs` logs in, or registers if the username is new. It does not use seed users or seed bot tokens. Tokens from `POST /api/bots` are stored in `desk-state.json` (keep that file private). A second start reuses that file, adds any missing catalog bots, removes leftover Exportao seats that are no longer in the catalog, and does not recreate existing rooms or bots. Re-run with `CHATAO_DESK_REPROVISION=1` only on a fresh database. Startup logs the health check, login or reuse, one line per bot, and failures. Passwords and bot tokens are not printed. Each bot process writes its name and, for model bots, the base URL, model, and whether a credential is set to `$TAOBOT_HOME/logs` (default `~/Taobots/logs`). Watcher and Exportao print only their names. `start-desk.sh` prints that same startup line once on the terminal. API keys and auth tokens are not printed. When every desk bot has started, the script prints `READY` with the bot count.

A fresh clone starts with `bash scripts/start-desk.sh` and no `.env`. Copy `.env.example` to `.env` only to override a default. Each bot package also has its own `.env.example`. `start-desk.sh` loads `$TAOBOTS_ROOT/.env` (default: this repo root). It does not load `../chatao/.env`. Variables already set in the shell win over the file. After load, desk bots see `CHATAO_URL`, `OPENAI_*`, `ANTHROPIC_*`, `BAOTAO_OPENAI_*`, and the admin vars from that file. The script logs that the taobots `.env` was loaded, or that none was found, and does not print values. `CHATAO_ROOT` still defaults to `../chatao` for the SDK. `.env` stays gitignored.

Baotao still needs its own OpenAI-compatible endpoint (`BAOTAO_OPENAI_*`, default agentao on `127.0.0.1:8325`). Curatao and the Claude seats use the same Claude runner. When `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, and `ANTHROPIC_MODEL` are unset and Claude Code has no stored login, that runner defaults them to `http://127.0.0.1:11434`, `ollama`, empty, and `qwen3`. A written value overrides the matching default. If Claude Code already has a stored login, those unset names stay unset so the login is used. A company machine with no `.env` keeps that login. Duty stays on the chatao server. Model, timeout, tools, workdir, API key, and CLI path stay in the bot process. Chat replies go through `startBot` from `@chatao/sdk`.

## API sequence

`provision.mjs` uses only:

- `POST /api/auth/login` or `POST /api/auth/register`
- `POST /api/bots` then `PATCH /api/bots/:id` so duties name the live bot ids
- `POST /api/flows` with graph node ids remapped to those live ids
- `POST /api/rooms` (catalog rooms set `autoExport: true`; the public server default is off)
- `POST /api/rooms/:id/bots` for each member
- `DELETE /api/rooms/:id/members/:actorId` and `DELETE /api/bots/:id` for leftover Exportao seats
- `PATCH /api/rooms/:id` to assign a flow
