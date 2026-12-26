#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
source scripts/config.sh
service(){
 name=$1
 shift
 file="$PIDESK_DIR/$name.pid"
 if [ -e "$file" ] && kill -0 "$(cat "$file")" 2>/dev/null; then
  if [ "$action" = up ]; then return; fi
  pid=$(cat "$file")
  case "$(ps -p "$pid" -o command=)" in
   *"api-1.0.0.jar"*|*"apps/web"*|*"apps/runtime"*|*"apps/simulator"*) kill -TERM "$pid" || true;;
   *) echo "PID 已变化，保留外部进程"; exit 1;;
  esac
  for ((j=0; j<60; j++)); do if ! kill -0 "$pid" 2>/dev/null; then break; fi; sleep .2; done
 fi
 if [ "$action" = down ]; then return; fi
 if [ "$name" = worker ]; then
  if [ "$MODEL_MODE" = live ] && [ -z "${DASHSCOPE_API_KEY:-}" ]; then echo "缺少 DASHSCOPE_API_KEY"; exit 1; fi
  nohup env -u DB_ROOT_PASSWORD -u API_PASSWORD -u SIM_DATABASE_URL -u SIM_PASSWORD -u CALLBACK_SECRET -u EVAL_SECRET "$@" </dev/null > "$PIDESK_DIR/$name.log" 2>&1 &
 else
  nohup env -u DASHSCOPE_API_KEY -u DB_ROOT_PASSWORD "$@" </dev/null > "$PIDESK_DIR/$name.log" 2>&1 &
 fi
 echo $! > "$file"
}
ready(){
 if [ "$action" = down ]; then return; fi
 for ((i=0;i<240;i++)); do
  if ! kill -0 "$(cat "$PIDESK_DIR/$name.pid")" 2>/dev/null; then echo "$name 启动失败，请检查端口和日志"; exit 1; fi
  if curl -fsS --max-time 2 "$1" >/dev/null 2>&1;then
   if [ "$name" != api ] || grep -q "Started PiDesk" "$PIDESK_DIR/api.log";then return;fi
  fi
  sleep .25
 done
 echo "$1 未就绪，查看 $PIDESK_DIR";exit 1
}
action=$1;shift
if [ $# -eq 0 ];then set -- simulator api worker web;fi
for svc in "$@"; do
 case $svc in
 simulator) service simulator node apps/simulator/index.mjs;ready "$SIM_URL/health";;
 api) if [ "$action" != down ];then
  cp apps/api/target/api-1.0.0.jar "$PIDESK_DIR/api-next.jar"
  mv "$PIDESK_DIR/api-next.jar" "$PIDESK_DIR/api-1.0.0.jar"
 fi
 service api java -jar "$PIDESK_DIR/api-1.0.0.jar";ready "$API_INTERNAL_URL/actuator/health";;
 worker) service worker node --import tsx apps/runtime/src/index.ts
 if [ "$action" != down ]; then
   for ((i=0;i<180;i++)); do
     if grep -q "Worker ready" "$PIDESK_DIR/worker.log"; then break; fi
     sleep .2
   done
   grep -q "Worker ready" "$PIDESK_DIR/worker.log" && kill -0 "$(cat "$PIDESK_DIR/worker.pid")" || { echo "Worker 未就绪"; exit 1; }
 fi;;
 web) service web node node_modules/vite/bin/vite.js apps/web --host 127.0.0.1 --port "$WEB_PORT" --strictPort;ready "http://127.0.0.1:$WEB_PORT";;
 esac
done
if [ "$action" != down ];then echo "PiDesk $APP_ENV http://127.0.0.1:$WEB_PORT";fi
