#!/usr/bin/env bash
set -eu
export APP_ENV=${APP_ENV:-dev}
case "$APP_ENV" in
  dev) offset=0;;
  demo) offset=10;;
  test) offset=20;;
  eval) offset=30;;
  *) echo "APP_ENV 必须为 dev / demo / test / eval"; exit 1;;
esac
export PIDESK_DIR="$PWD/.local/$APP_ENV"
mkdir -p "$PIDESK_DIR" "$PWD/evals/reports"
if [ ! -e "$PIDESK_DIR/credentials" ]; then
  (
    umask 077
    tmp=$(mktemp "$PIDESK_DIR/credentials.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    instance=$(openssl rand -hex 6)
    printf 'PIDESK_INSTANCE=%s\n' "$instance" > "$tmp"
    for v in DB_ROOT_PASSWORD API_PASSWORD SIM_PASSWORD WORKER_SECRET CALLBACK_SECRET EVAL_SECRET; do
      value=$(openssl rand -hex 24)
      printf '%s=%s\n' "$v" "$value" >> "$tmp"
    done
    # Publish only a complete file, even if two commands start together.
    ln "$tmp" "$PIDESK_DIR/credentials" 2>/dev/null || test -s "$PIDESK_DIR/credentials"
  )
fi
test -s "$PIDESK_DIR/credentials" || { echo "凭据文件为空，请恢复该环境的原凭据" >&2; exit 1; }
unset PIDESK_INSTANCE
set -a
. "$PIDESK_DIR/credentials"
# Older installations keep their existing volumes. New copies get their own.
COMPOSE_PROJECT_NAME="pidesk-${APP_ENV}${PIDESK_INSTANCE:+-$PIDESK_INSTANCE}"
DB_PORT=$((55437+offset))
REDIS_PORT=$((56387+offset))
SERVER_PORT=$((18081+offset))
SIM_PORT=$((18082+offset))
WEB_PORT=$((5173+offset))
if [ "$APP_ENV" = dev ];then
 WEB_PORT=5177
 SERVER_PORT=18141
 SIM_PORT=18142
fi
DATABASE_URL="jdbc:postgresql://127.0.0.1:$DB_PORT/desk"
SIM_DATABASE_URL="postgresql://simulator:$SIM_PASSWORD@127.0.0.1:$DB_PORT/simulator"
REDIS_URL="redis://127.0.0.1:$REDIS_PORT"
API_INTERNAL_URL="http://127.0.0.1:$SERVER_PORT"
SIM_URL="http://127.0.0.1:$SIM_PORT"
MCP_URL="$API_INTERNAL_URL/mcp"
MODEL_PRIMARY=${MODEL_PRIMARY:-deepseek-v4.1-flash-1214}
if [ -z "${MODEL_MODE:-}" ]; then
  MODEL_MODE=fixture
  if [ "$APP_ENV" = dev ] && [ -n "${DASHSCOPE_API_KEY:-}" ]; then MODEL_MODE=live; fi
fi
if [ "$MODEL_MODE" != live ]; then unset DASHSCOPE_API_KEY; fi
if [ "$MODEL_MODE" = ollama ]; then MODEL_PRIMARY=qwen3:4b; WORKER_CONCURRENCY=1; unset DASHSCOPE_API_KEY; fi
if [ "$APP_ENV" = eval ] && [ "${EVAL_LANES:-1}" -gt 1 ];then
 # Avoid JVM 21 virtual-thread carrier starvation during concurrent MVC cold start.
 SPRING_THREADS_VIRTUAL_ENABLED=false
 EVAL_LINK=${EVAL_LINK:-$(openssl rand -hex 24)}
fi
if [ "$APP_ENV" = eval ] && [ "$MODEL_MODE" = live ]; then
 EVAL_LEDGER=${EVAL_LEDGER:-$PIDESK_DIR/usage-$(date -u +%Y%m%dT%H%M%SZ).jsonl}
fi
set +a
