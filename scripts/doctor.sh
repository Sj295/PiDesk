#!/usr/bin/env bash
set -eu
source scripts/config.sh
for cmd in java mvn node npm python3.12 uv docker openssl curl;do
 command -v "$cmd" >/dev/null || { echo "缺少 $cmd";exit 1; }
done
java -version 2>&1 | head -1
mvn -version | sed -n '1p'
node -v; npm -v; python3.12 -V
docker compose version
docker info --format "Docker {{.ServerVersion}}"
if [ "$MODEL_MODE" = live ] && [ -z "${DASHSCOPE_API_KEY:-}" ]; then echo "缺少 DASHSCOPE_API_KEY";exit 1;fi
echo "环境 $APP_ENV · $MODEL_MODE · $MODEL_PRIMARY"
python3.12 - <<'PY'
import os,socket
for key in ['WEB_PORT','SERVER_PORT','SIM_PORT','REDIS_PORT','DB_PORT']:
    port=int(os.environ[key])
    with socket.socket() as s:
        print(key,port,"正在使用" if s.connect_ex(('127.0.0.1',port))==0 else "空闲")
PY
