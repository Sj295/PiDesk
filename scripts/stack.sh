#!/usr/bin/env bash
set -eu
source scripts/config.sh
stack=(docker compose -f compose.yaml -f infra/stack.yaml)
if [ "$1" = down ]; then
 if [[ "$APP_ENV" = test || "$APP_ENV" = eval ]]; then
   bash scripts/manage.sh down web worker api simulator
   docker compose down
 else
   "${stack[@]}" down
 fi
 exit
fi
if [[ "$APP_ENV" != dev && "$APP_ENV" != demo ]]; then echo "请使用 make test 或 make eval"; exit 1; fi
if [ "$MODEL_MODE" = ollama ]; then
  echo "Local Ollama runs on the host. Use MODEL_MODE=ollama make eval SPLIT=dev."
  exit 1
fi
if [ "$MODEL_MODE" = live ]; then
  test -n "${DASHSCOPE_API_KEY:-}" || { echo '缺少 DASHSCOPE_API_KEY'; exit 1; }
else
  unset DASHSCOPE_API_KEY
fi
"${stack[@]}" up -d --wait db redis
"${stack[@]}" up -d --wait --force-recreate --no-deps simulator
"${stack[@]}" up -d --wait --force-recreate --no-deps api
"${stack[@]}" up -d --wait --force-recreate --no-deps worker web prometheus
curl -fsS --retry 4 --retry-connrefused "http://127.0.0.1:$WEB_PORT/" >/dev/null
echo "PiDesk $APP_ENV · $MODEL_MODE · http://127.0.0.1:$WEB_PORT"
