#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=sim_password="$SIM_PASSWORD" --set=api_password="$API_PASSWORD" <<'SQL'
CREATE ROLE simulator LOGIN PASSWORD :'sim_password';
CREATE DATABASE simulator OWNER simulator;
CREATE ROLE pidesk LOGIN PASSWORD :'api_password';
REVOKE CONNECT ON DATABASE simulator FROM PUBLIC;
GRANT CONNECT ON DATABASE simulator TO simulator;
REVOKE CONNECT ON DATABASE desk FROM PUBLIC;
GRANT CONNECT ON DATABASE desk TO pidesk;
GRANT ALL ON SCHEMA public TO pidesk;
CREATE EXTENSION IF NOT EXISTS vector;
SQL
