#!/usr/bin/env bash
# Provision the personal desk through the Chatao HTTP API, then start
# the desk bot processes. Does not start the server or client - run
# public chatao `scripts/start-all.sh` first.
#
#   bash scripts/start-desk.sh
# Configuration: the config block below (after .env load) is the one
# place desk URL and credential values are set. Bot code has no
# defaults; a required value missing from shell, .env, and that block
# fails fast in the bot, naming the variable. The model is per bot
# and lives only in the Chatao database.
#
# DESK_CHATAO_ROOT  chatao checkout for protocol and SDK
#              (default: ../chatao next to this repo)
# TAOBOTS_ROOT  taobots repo root whose .env is loaded (default: this
#              repo). Shell vars win over the file. Values are not printed.
set -euo pipefail

DESK="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Standing paths, written here explicitly; shell/.env may override.
TAOBOTS_ROOT="${TAOBOTS_ROOT:-$DESK}"
DESK_CHATAO_ROOT="${DESK_CHATAO_ROOT:-$DESK/../chatao}"
if [[ ! -d "$DESK_CHATAO_ROOT" ]]; then
  printf 'start-desk: %s\n' "DESK_CHATAO_ROOT=$DESK_CHATAO_ROOT is not a directory" >&2
  exit 1
fi
DESK_CHATAO_ROOT="$(cd "$DESK_CHATAO_ROOT" && pwd)"

log() { printf 'start-desk: %s\n' "$*"; }
fail() { printf 'start-desk: %s\n' "$*" >&2; exit 1; }

if [[ ! -f "$DESK_CHATAO_ROOT/package.json" ]]; then
  fail "DESK_CHATAO_ROOT=$DESK_CHATAO_ROOT is not a chatao checkout"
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

TAOBOT_HOME="${TAOBOT_HOME:-$HOME/Taobots}"
STATE="${DESK_STATE:-$DESK/desk-state.json}"
PIDS=()
LOG_FILES=()
STARTED=0

# --- Desk configuration ---------------------------------------------------
# The one visible place each URL and credential value is set. Shell
# and .env values win; these assignments only fill names still unset
# or empty. Edit a value here to change the desk's standing
# configuration. Home and company differ; change this block or .env
# when the company URL or token differs.
# Catalog `model:` seeds the database on first create. After that the
# bot detail Model owns the turn. Start-desk does not set a model.
# Claude seats and Curatao. Local desk fills Ollama when the URL and
# credential are unset. A non-empty shell or .env value wins, so the
# company Mac sets the override in .env. The Claude model is the
# database value on the turn.
set_config() {
  local name="$1" value="$2"
  if [[ -z "${!name:-}" ]]; then
    printf -v "$name" '%s' "$value"
    export "$name"
  fi
}
set_config CHATAO_URL "http://127.0.0.1:8787"
# OpenAI-compatible seats (grammar, concise, and the other openai bots).
set_config OPENAI_BASE_URL "http://127.0.0.1:11434/v1"
set_config OPENAI_API_KEY "ollama"
# Baotao -> agentao.
set_config BAOTAO_OPENAI_BASE_URL "http://127.0.0.1:8325/v1"
set_config BAOTAO_OPENAI_API_KEY "ollama"
# Photao -> agentao. Its key is its own, never Baotao's.
set_config PHOTAO_OPENAI_BASE_URL "http://127.0.0.1:8325/v1"
set_config PHOTAO_OPENAI_API_KEY "ollama"
set_config PHOTAO_ROOT "$HOME/Workspaces/contextao/photos/originals"
set_config PHOTAO_THUMBNAILS_ROOT "$HOME/Workspaces/contextao/photos/thumbnails"
set_config DIGESTAO_TIME "19:00"
# Claude seats + Curatao runner. Local Ollama when unset.
set_config CLAUDE_BIN "claude"
set_config CLAUDE_TIMEOUT_MS "600000"
set_config CURATAO_CLAUDE_TIMEOUT_MS "180000"
set_config ANTHROPIC_BASE_URL "http://127.0.0.1:11434"
if [[ -z "${ANTHROPIC_AUTH_TOKEN:-}" && -z "${ANTHROPIC_API_KEY:-}" ]]; then
  set_config ANTHROPIC_AUTH_TOKEN "ollama"
fi
# Watcher / Exportao timing.
set_config WATCHER_QUIET_MS "1000"
set_config WATCHER_SCAN_MS "1000"
set_config EXPORTAO_DEBOUNCE_MS "90000"
# Desk login: DESK_USERNAME/PASSWORD, else DESK_ADMIN_*, else the
# local desk pair written here.
if [[ -z "${DESK_USERNAME:-}" ]]; then
  DESK_USERNAME="${DESK_ADMIN_USERNAME:-}"
fi
if [[ -z "$DESK_USERNAME" ]]; then
  DESK_USERNAME="admin"
fi
if [[ -z "${DESK_PASSWORD:-}" ]]; then
  DESK_PASSWORD="${DESK_ADMIN_PASSWORD:-}"
fi
if [[ -z "$DESK_PASSWORD" ]]; then
  DESK_PASSWORD="1234"
fi
export DESK_USERNAME DESK_PASSWORD
set_config DESK_DISPLAY_NAME "$DESK_USERNAME"
# Model is per bot in the database. Drop leftover process model names
# so a shell or .env value cannot become a desk-wide model.
unset OPENAI_MODEL BAOTAO_OPENAI_MODEL PHOTAO_OPENAI_MODEL ANTHROPIC_MODEL

log "health check ${CHATAO_URL}/api/health"
if ! curl -sf "$CHATAO_URL/api/health" >/dev/null; then
  fail "health check failed: server is not healthy at $CHATAO_URL - start chatao first"
fi
log "health check ok"

# Provision reconciles against the server every start: desk-state.json
# is only an id/token cache, so a rebuilt DB or a deleted cache file
# is repaired instead of trusted.
if [[ "${DESK_REPROVISION:-0}" == "1" ]]; then
  log "login/provision as ${DESK_USERNAME} (DESK_REPROVISION=1)"
else
  log "login/provision as ${DESK_USERNAME} (reconcile desk-state.json against server)"
fi
if ! CHATAO_URL="$CHATAO_URL" DESK_USERNAME="$DESK_USERNAME" \
  DESK_PASSWORD="$DESK_PASSWORD" DESK_DISPLAY_NAME="$DESK_DISPLAY_NAME" \
  DESK_STATE="$STATE" \
  node "$DESK/scripts/provision.mjs"; then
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
        line="$(grep -E -m1 '^\[(claude-bot|openai-bot|curatao-bot|watcher-bot|exportao-bot|photao-bot)\] name=' "$logfile" || true)"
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
        env -u OPENAI_MODEL -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        OPENAI_BASE_URL="$OPENAI_BASE_URL" \
        OPENAI_API_KEY="$OPENAI_API_KEY" \
        npm start -w @taobots/openai-bot
      ;;
    agentao)
      start_bg "$workdir" \
        env -u OPENAI_BASE_URL -u OPENAI_MODEL -u OPENAI_API_KEY \
        -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        OPENAI_BASE_URL="$BAOTAO_OPENAI_BASE_URL" \
        OPENAI_API_KEY="$BAOTAO_OPENAI_API_KEY" \
        npm start -w @taobots/openai-bot
      ;;
    photao)
      start_bg "$workdir" \
        env -u OPENAI_BASE_URL -u OPENAI_MODEL -u OPENAI_API_KEY \
        -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        OPENAI_BASE_URL="$PHOTAO_OPENAI_BASE_URL" \
        OPENAI_API_KEY="$PHOTAO_OPENAI_API_KEY" \
        PHOTAO_ROOT="$PHOTAO_ROOT" \
        PHOTAO_THUMBNAILS_ROOT="$PHOTAO_THUMBNAILS_ROOT" \
        npx tsx "$DESK/photao-bot/src/index.ts"
      ;;
    claude)
      write_mcp "$slug" "$workdir"
      start_bg "$workdir" \
        env -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_BIN="$CLAUDE_BIN" CLAUDE_TIMEOUT_MS="$CLAUDE_TIMEOUT_MS" \
        CLAUDE_WORKDIR="$workdir" CLAUDE_STREAM=1 \
        CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1 \
        npx tsx "$DESK/claude-bot/src/index.ts"
      ;;
    curatao)
      write_mcp "$slug" "$workdir"
      start_bg "$workdir" \
        env -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        CLAUDE_BIN="$CLAUDE_BIN" CLAUDE_TIMEOUT_MS="$CURATAO_CLAUDE_TIMEOUT_MS" \
        CURATAO_INPUT_DIR="$TAOBOT_HOME/taobot_exportao" \
        CLAUDE_WORKDIR="$workdir" CLAUDE_STREAM=1 \
        CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1 \
        npx tsx "$DESK/curatao-bot/src/index.ts"
      ;;
    watcher)
      mkdir -p "$workdir"
      start_bg "$workdir" \
        env -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME -u CHATAO_ROOM_ID -u CHATAO_READER_ID \
        BOT_TOKEN="$token" ROOM_ID="$room" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        WATCHER_QUIET_MS="$WATCHER_QUIET_MS" WATCHER_SCAN_MS="$WATCHER_SCAN_MS" \
        CLAUDE_WORKDIR="$workdir" READER_ID="$READER_ID" \
        npx tsx "$DESK/watcher-bot/src/index.ts"
      ;;
    exportao)
      mkdir -p "$workdir"
      start_bg "$workdir" \
        env -u CHATAO_BOT_TOKEN -u CHATAO_BOT_NAME \
        BOT_TOKEN="$token" \
        BOT_NAME="$name" \
        CHATAO_URL="$CHATAO_URL" \
        EXPORTAO_DEBOUNCE_MS="$EXPORTAO_DEBOUNCE_MS" \
        CLAUDE_WORKDIR="$workdir" \
        npx tsx "$DESK/exportao-bot/src/index.ts"
      ;;
    *)
      fail "unknown runtime $kind"
      ;;
  esac
  STARTED=$((STARTED + 1))
done < <(
  STATE="$STATE" DESK="$DESK" node "$DESK/scripts/launch-list.mjs"
) || fail "could not read catalog launch list from $STATE"

if (( STARTED == 0 )); then
  fail "no desk bots started"
fi


# Digestao nightly trigger: one @Digestao post in Robotao each evening
# at DIGESTAO_TIME local (config block above). DIGESTAO=0 disables. Lives
# and dies with the desk; no server cron, no catch-up after the time.
if [[ "${DIGESTAO:-1}" != "0" ]]; then
  digestao_workdir="$TAOBOT_HOME/taobot_digestao"
  mkdir -p "$digestao_workdir/logs"
  (
    cd "$DESK"
    env CHATAO_URL="$CHATAO_URL" DESK_USERNAME="$DESK_USERNAME" \
      DESK_PASSWORD="$DESK_PASSWORD" DIGESTAO_TIME="$DIGESTAO_TIME" \
      node "$DESK/scripts/digestao-schedule.mjs" \
      >"$digestao_workdir/logs/schedule.log" 2>&1
  ) &
  PIDS+=("$!")
  log "digestao nightly trigger at $DIGESTAO_TIME (DIGESTAO=0 disables)"
fi

print_bot_startup_logs
log "READY - ${STARTED} desk bots started"
wait
