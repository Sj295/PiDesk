#!/usr/bin/env bash
set -eu
[ "$APP_ENV" = eval ]
[[ "$EVAL_LANES" =~ ^([1-9]|1[0-6])$ ]]
# Only the dedicated eval cluster can be selected. The main dev stack is never reset.
for ((i=1;i<EVAL_LANES;i++));do
  docker compose -p "pidesk-eval${PIDESK_INSTANCE:+-$PIDESK_INSTANCE}" exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d postgres <<SQL
select 'create database desk_eval_$i owner pidesk' where not exists(select from pg_database where datname='desk_eval_$i')
\gexec
select 'create database simulator_eval_$i owner simulator' where not exists(select from pg_database where datname='simulator_eval_$i')
\gexec
revoke connect on database desk_eval_$i from public;
revoke connect on database simulator_eval_$i from public;
\connect desk_eval_$i
create extension if not exists vector;
SQL
done
