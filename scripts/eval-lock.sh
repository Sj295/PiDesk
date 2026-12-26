# Source in the controlling shell. Hold the same file description until the
# batch and its EXIT trap have both completed, including simulator teardown.
exec 9>"$PIDESK_DIR/batch.lock"
.venv/bin/python -c 'import fcntl; fcntl.flock(9, fcntl.LOCK_EX)'
