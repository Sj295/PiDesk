#!/usr/bin/env bash
set -eu
source scripts/config.sh
dir="$PIDESK_DIR/backups/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$dir"
umask 077
for db in desk simulator;do
 docker compose exec -T db pg_dump -U postgres -Fc "$db" > "$dir/$db.dump"
 if [ "${1:-}" = verify ];then
   clone="verify_${db}_$$"
   docker compose exec -T db createdb -U postgres "$clone"
   docker compose exec -T db pg_restore -U postgres --exit-on-error -d "$clone" < "$dir/$db.dump"
   if [ "$db" = desk ];then
     sql="select (select count(*) from ticket),(select sum(on_hand) from stock),(select sum(held) from stock),(select count(*) from decision),(select count(*) from operation where state='PENDING')"
   else
     sql="select count(*) from ledger"
   fi
   docker compose exec -T db psql -U postgres -At -d "$db" -c "$sql" > "$dir/$db.before"
   docker compose exec -T db psql -U postgres -At -d "$clone" -c "$sql" > "$dir/$db.after"
   diff "$dir/$db.before" "$dir/$db.after"
   docker compose exec -T db dropdb -U postgres "$clone"
   echo "$db 恢复比对通过"
 fi
done
echo "$dir"
