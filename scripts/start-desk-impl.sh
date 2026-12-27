#!/usr/bin/env bash
# Provision the personal desk through the Chatao HTTP API, then start
# the desk bot processes. Does not start the server or client — run
# public chatao `scripts/start-all.sh` first.
#
#   bash scripts/start-desk.sh
# Unset CHATAO_USERNAME / CHATAO_PASSWORD use CHATAO_ADMIN_* when set,
# otherwise local default admin / 1234.
#
# CHATAO_ROOT  chatao checkout for protocol and SDK
#              (default: ../chatao next to this repo)
# TAOBOTS_ROOT  taobots repo root whose .env is loaded (default: this
#              repo). Shell vars win over the file. Values are not printed.
set -euo pipefail

DESK="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAOBOTS_ROOT="${TAOBOTS_ROOT:-$DESK}"
if [[ -z "${CHATAO_ROOT:-}" ]]; then
  if [[ ! -d "$DESK/../chatao" ]]; then
    printf 'start-desk: %s\n' "CHATAO_ROOT is unset and $DESK/../chatao is not a directory" >&2
    exit 1
  fi
  CHATAO_ROOT="$(cd "$DESK/../chatao" && pwd)"
fi

log() { printf 'start-desk: %s\n' "$*"; }
fail() { printf 'start-desk: %s\n' "$*" >&2; exit 1; }

if [[ ! -f "$CHATAO_ROOT/package.json" ]]; then
  fail "CHATAO_ROOT=$CHATAO_ROOT is not a chatao checkout"
fi

# Skip keys already set in the shell. Do not print values.
# Load only the taobots repo .env, not the sibling chatao checkout.
TAOBOTS_ENV_FILE="$TAOBOTS_ROOT/.env"
if [[ -f "$TAOBOTS_ENV_FILE" ]]; then
  while IFS= read -r _env_line || [[ -n "$_env_line" ]]; do
    _env_line="${_env_line%$'\r'}"
    _env_line="${_env_line#"${_env_line%%[![:space:]]*}"}"
    [[ -z "$_env_line" || "$_env_line" == \#* ]] && continue
    _env_line="${_env_line#export }"
    [[ "$_env_line" == *=* ]] || continue
    _env_key="${_env_line%%=*}"
    _env_key="${_env_key%"${_env_key##*[![:space:]]}"}"
    [[ "$_env_key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    _env_value="${_env_line#*=}"
    _env_value="${_env_value#"${_env_value%%[![:space:]]*}"}"
    _env_value="${_env_value%"${_env_value##*[![:space:]]}"}"
    if [[ "$_env_value" == \"*\" || "$_env_value" == \'*\' ]]; then
      _env_value="${_env_value:1:${#_env_value}-2}"
    fi
    if [[ -z "${!_env_key+x}" ]]; then
      printf -v "$_env_key" '%s' "$_env_value"
      export "$_env_key"
    fi
  done < "$TAOBOTS_ENV_FILE"
  unset _env_line _env_key _env_value
  log "loaded $TAOBOTS_ENV_FILE"
else
  log "no env file at $TAOBOTS_ENV_FILE"
fi

CHATAO_URL="${CHATAO_URL:-http://127.0.0.1:8787}"
TAOBOT_HOME="${TAOBOT_HOME:-$HOME/Taobots}"
STATE="${CHATAO_DESK_STATE:-$DESK/desk-state.json}"
PIDS=()
LOG_FILES=()
STARTED=0
if [[ -z "${CHATAO_USERNAME:-}" ]]; then
  CHATAO_USERNAME="${CHATAO_ADMIN_USERNAME:-admin}"
fi
if [[ -z "${CHATAO_PASSWORD:-}" ]]; then
  CHATAO_PASSWORD="${CHATAO_ADMIN_PASSWORD:-1234}"
fi
export CHATAO_USERNAME CHATAO_PASSWORD

log "health check ${CHATAO_URL}/api/health"
if ! curl -sf "$CHATAO_URL/api/health" >/dev/null; then
  fail "health check failed: server is not healthy at $CHATAO_URL — start chatao first"
fi
log "health check ok"

# Provision reconciles against the server every start: desk-state.json
# is only an id/token cache, so a rebuilt DB or a deleted cache file
# is repaired instead of trusted.
if [[ "${CHATAO_DESK_REPROVISION:-0}" == "1" ]]; then
  log "login/provision as ${CHATAO_USERNAME} (CHATAO_DESK_REPROVISION=1)"
else
  log "login/provision as ${CHATAO_USERNAME} (reconcile desk-state.json against server)"
fi
if ! CHATAO_URL="$CHATAO_URL" CHATAO_DESK_STATE="$STATE" node "$DESK/scripts/provision.mjs"; then
  fail "provision failed"
fi

cleanup() {
  local code=$?
  trap - EXIT INT TERM
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  sleep 0.3
  for pid in "${PIDS[@]:-}"; do
    kill -9 "$pid" 2>/dev/null || true
  done
  exit "$code"
}
trap cleanup EXIT INT TERM

# Each bot logs inside its own workdir: $workdir/logs/bot.log
start_bg() {
  local workdir="$1"
  shift
  mkdir -p "$workdir/logs"
  local logfile="$workdir/logs/bot.log"
  (
    cd "$DESK"
    "$@" >"$logfile" 2>&1
  ) &
  PIDS+=("$!")
  LOG_FILES+=("$logfile")
}

# Bot stdout goes to the log file. Copy only the startup line onto this
# terminal so each bot prints once, with name and, for model bots, base
# URL, model, and credential set/unset. The bot formatters never put the
# secret on that line.
print_bot_startup_logs() {
  local deadline=$((SECONDS + 20))
  local total=${#LOG_FILES[@]}
  local printed=0
  local -a done_flags=()
  local i logfile line
  for ((i = 0; i < total; i++)); do
    done_flags[$i]=0
  done
  while (( printed < total && SECONDS < deadline )); do
    for ((i = 0; i < total; i++)); do
      if (( done_flags[i] == 1 )); then
        continue
      fi
      logfile="${LOG_FILES[$i]}"
      line=""
      if [[ -f "$logfile" ]]; then
        line="$(grep -E -m1 '^\[(claude-bot|openai-bot|curatao-bot|watcher-bot|exportao-bot)\] name=' "$logfile" || true)"
      fi
      if [[ -n "$line" ]]; then
        log "$line"
        done_flags[$i]=1
        printed=$((printed + 1))
      fi
    done
    if (( printed < total )); then
      sleep 0.1
    fi
  done
  for ((i = 0; i < total; i++)); do
    if (( done_flags[i] == 0 )); then
      log "startup line missing in ${LOG_FILES[$i]}"
    fi
  done
}

write_mcp() {
  local slug="$1" workdir="$2"
  mkdir -p "$workdir"
  if ! npx --no-install tsx "$DESK/claude-bot/scripts/write-mcp-config.ts" "$slug" "$workdir" >/dev/null; then
    fail "write mcp config failed for $slug"
  fi
}

READER_ID="$(
  STATE="$STATE" node --input-type=module -e \
    'import { readFileSync } from "node:fs";
     const state = JSON.parse(readFileSync(process.env.STATE, "utf8"));
     process.stdout.write(state.readerId || "");'
)" || fail "could not read desk-state.json at $STATE"

log "starting desk bots from $STATE"

while IFS=$'\t' read -r kind token room slug key name model; do
  workdir="$TAOBOT_HOME/taobot_${slug}"
  case "$kind" in
    openai)
      start_bg "$workdir" \
        env CHATAO_BOT_TOKEN="$token" CHATAO_ROOM_ID="$room" \
        CHATAO_BOT_NAME="$name" CHATAO_BOT_MODEL="$model" \
        CHATAO_URL="$CHATAO_URL" \
        npm start -w @taobots/openai-bot
      ;;
    baotao)
      start_bg "$workdir" \
        env -u OPENAI_BASE_URL -u OPENAI_MODEL -u OPENAI_API_KEY \
        CHATAO_BOT_TOKEN="$token" CHATAO_ROOM_ID="$room" \
        CHATAO_BOT_NAME="$name" CHATAO_BOT_MODEL="$model" \
        CHATAO_URL="$CHATAO_URL" \
        OPENAI_BASE_URL="${BAOTAO_OPENAI_BASE_URL:-http://127.0.0.1:8325/v1}" \
        OPENAI_MODEL="${BAOTAO_OPENAI_MODEL:-projects}" \
        OPENAI_API_KEY="${BAOTAO_OPENAI_API_KEY:-ollama}" \
        npm start -w @taobots/openai-bot
      ;;
    claude)
      write_mcp "$slug" "$workdir"
      start_bg "$workdir" \
        env CHATAO_BOT_TOKEN="$token" CHATAO_ROOM_ID="$room" \
        CHATAO_BOT_NAME="$name" CHATAO_BOT_MODEL="$model" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_WORKDIR="$workdir" CLAUDE_STREAM=1 \
        CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1 \
        npx tsx "$DESK/claude-bot/src/index.ts"
      ;;
    curatao)
      write_mcp "$slug" "$workdir"
      start_bg "$workdir" \
        env CHATAO_BOT_TOKEN="$token" CHATAO_ROOM_ID="$room" \
        CHATAO_BOT_NAME="$name" CHATAO_BOT_MODEL="$model" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_WORKDIR="$workdir" CLAUDE_STREAM=1 \
        CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1 \
        npx tsx "$DESK/curatao-bot/src/index.ts"
      ;;
    watcher)
      mkdir -p "$workdir"
      start_bg "$workdir" \
        env CHATAO_BOT_TOKEN="$token" CHATAO_ROOM_ID="$room" \
        CHATAO_BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_WORKDIR="$workdir" CHATAO_READER_ID="$READER_ID" \
        npx tsx "$DESK/watcher-bot/src/index.ts"
      ;;
    exportao)
      mkdir -p "$workdir"
      start_bg "$workdir" \
        env CHATAO_BOT_TOKEN="$token" \
        CHATAO_BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_WORKDIR="$workdir" \
        npx tsx "$DESK/exportao-bot/src/index.ts"
      ;;
    *)
      fail "unknown launch kind $kind"
      ;;
  esac
  STARTED=$((STARTED + 1))
done < <(
  STATE="$STATE" DESK="$DESK" node --input-type=module -e '
    import { readFileSync, readdirSync } from "node:fs";
    import path from "node:path";
    const state = JSON.parse(readFileSync(process.env.STATE, "utf8"));
    const launch = JSON.parse(readFileSync(path.join(process.env.DESK, "scripts/launch.json"), "utf8"));
    const catalogModels = {};
    for (const file of readdirSync(path.join(process.env.DESK, "catalog/bots"))) {
      if (!file.endsWith(".md")) continue;
      const raw = readFileSync(path.join(process.env.DESK, "catalog/bots", file), "utf8");
      const front = raw.match(/^---\n([\s\S]*?)\n---/);
      if (!front) continue;
      const key = front[1].match(/^key:\s*(.+)$/m)?.[1]?.trim();
      const model = front[1].match(/^model:\s*(.+)$/m)?.[1]?.trim().replace(/^"|"$/g, "");
      if (key && model) catalogModels[key] = model;
    }
    const kinds = ["openai", "baotao", "claude", "curatao", "watcher", "exportao"];
    for (const kind of kinds) {
      for (const key of launch[kind]) {
        const bot = state.bots[key];
        const roomKey = launch.roomForBot[key];
        const roomId = kind === "exportao" ? "-" : state.rooms[roomKey]?.id;
        if (!bot || !roomId || (kind === "exportao" && roomKey)) {
          console.error("missing state for " + key);
          process.exit(1);
        }
        const slug = launch.claudeSlug[key] || key;
        const name = bot.name || key;
        process.stdout.write([kind, bot.token, roomId, slug, key, name, catalogModels[key] || ""].join("\t") + "\n");
      }
    }
  '
) || fail "could not read launch list from $STATE"

if (( STARTED == 0 )); then
  fail "no desk bots started"
fi

print_bot_startup_logs
log "READY — ${STARTED} desk bots started"
wait
