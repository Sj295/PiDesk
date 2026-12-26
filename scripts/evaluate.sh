#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
export APP_ENV=eval
source scripts/config.sh
source scripts/eval-lock.sh
export EVAL_LANES=${EVAL_LANES:-1}
[[ "$EVAL_LANES" =~ ^([1-9]|1[0-6])$ ]] || { echo '评测并发应在 1 到 16 之间';exit 1; }
export DISPATCH_MS=${DISPATCH_MS:-100}
case "$MODEL_MODE" in
  fixture) unset DASHSCOPE_API_KEY ;;
  ollama) test "$EVAL_LANES" = 1 || { echo "本地模型使用单通道";exit 1; }
    node --import tsx --input-type=module -e 'import {verifyOllama} from "./apps/runtime/src/ollama.ts"; await verifyOllama()' ;;
  live)
    : "${DASHSCOPE_API_KEY:?缺少百炼密钥}" "${EVAL_COST_LIMIT:?请设置总预算（元）}"
    export MODEL_FALLBACK=""
    echo "真实评测 ${MODEL_PRIMARY}，预算 ¥${EVAL_COST_LIMIT}，保留每次调用的用量账本" ;;
  *) echo "未知的 MODEL_MODE"; exit 1;;
esac
if [ "$EVAL_LANES" -gt 1 ];then
 bash scripts/eval-dbs.sh > "$PIDESK_DIR/bootstrap.log"
fi
bash scripts/manage.sh down worker
trap 'bash scripts/manage.sh down worker api simulator' EXIT
bash scripts/manage.sh restart simulator api worker 9>&-
if [ "$EVAL_LANES" -gt 1 ];then .venv/bin/python evals/verify_lanes.py; fi
.venv/bin/python -u evals/run.py "$@"
