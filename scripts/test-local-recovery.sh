#!/usr/bin/env bash
# Disposable logical restore rehearsal. No external connection arguments.
set -euo pipefail
[[ $# == 0 && -f tests/postgres-client-contract.mjs ]] || { echo 'Run at repository root with no arguments' >&2; exit 2; }
umask 077
work=$(mktemp -d)
cluster="$work/source"
cleanup() {
  if [[ -f "$cluster/postmaster.pid" ]]; then
    pg_ctl -D "$cluster" stop -m fast -w || return 1
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
# Ignore inherited service files, endpoints and database credentials.
for name in ${!PG@}; do unset "$name"; done
unset DATABASE_URL
export PGHOST=127.0.0.1 PGUSER=pack1_ci PGDATABASE=pack1
start_cluster() {
  PGPORT=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  PGPASSWORD=$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("hex"))')
  export PGPORT PGPASSWORD
  printf '%s\n' "$PGPASSWORD" >"$work/password"
  initdb -D "$cluster" -U "$PGUSER" --encoding=UTF8 --no-locale -A scram-sha-256 --pwfile="$work/password" >/dev/null
  pg_ctl -D "$cluster" -l "$work/server.log" -o "-c unix_socket_directories='' -h 127.0.0.1 -p $PGPORT" start -w
  createdb pack1
}
start_cluster
export PACK1_TEST_DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/pack1"
node scripts/prepare-test-database.mjs >"$work/migrations.log" 2>&1 || { echo 'Fixture preparation failed' >&2; exit 1; }
node tests/postgres-client-contract.mjs >"$work/contracts.log" 2>&1 || { echo 'Client fixture failed' >&2; exit 1; }
# These rows must survive independently of fixture cleanup in the client test.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
WITH identity AS (
  INSERT INTO neon_auth."user"(id,name,email,"emailVerified")
  VALUES(gen_random_uuid(),'Restore fixture','restore@example.invalid',true) RETURNING id
), owner AS (
  INSERT INTO players(id,display_name,username_owned)
  VALUES(gen_random_uuid(),'Restore fixture',true) RETURNING id
), linked AS (
  INSERT INTO account_links(auth_user_id,player_id) SELECT identity.id,owner.id FROM identity,owner
  RETURNING auth_user_id,player_id
), membership AS (
  INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at)
  SELECT auth_user_id,'custom_corpus','apple-app-store','restore-fixture',now()+interval '1 day' FROM linked
)
INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json)
SELECT player_id,'2026-07-01','mixed','draft_run',80,'B','[]'::jsonb FROM linked;
SQL
pg_dump -Fc -f "$work/fixture.dump" pack1
fingerprint() {
  local table
  for table in 'neon_auth."user"' players account_links entitlement_grants draft_run_sessions draft_run_schedules game_results scores; do
    # Compare every column, including saved decisions, timestamps and immutable scores.
    psql -XAt -v ON_ERROR_STOP=1 -c "SELECT md5(to_jsonb(t)::text) FROM $table t ORDER BY 1" >"$work/$1.$table"
    [[ -s "$work/$1.$table" ]] || { echo "Empty fixture for $table" >&2; exit 1; }
  done
  psql -XAt -v ON_ERROR_STOP=1 >"$work/$1.privileges" <<'SQL'
SELECT rolname,rolcanlogin,rolinherit,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
       pg_has_role(current_user,oid,'MEMBER')
  FROM pg_roles WHERE rolname LIKE 'pack1_lab_%' ORDER BY 1;
SELECT grantee,table_schema,table_name,column_name,privilege_type,is_grantable
  FROM information_schema.column_privileges WHERE grantee LIKE 'pack1_lab_%' ORDER BY 1,2,3,4,5,6;
SQL
  grep -q 'pack1_lab_task_jobs' "$work/$1.privileges"
}
fingerprint source
pg_ctl -D "$cluster" stop -m fast -w
unset PACK1_TEST_DATABASE_URL
cluster="$work/destination"
start_cluster
# Database dumps omit cluster roles. Re-create only the local NOLOGIN prerequisites
# from migration 0085. Keep pg_restore ACL processing and fail on unknown grantees.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE pack1_lab_writer_task NOLOGIN NOINHERIT;
CREATE ROLE pack1_lab_reviewer_task NOLOGIN NOINHERIT;
CREATE ROLE pack1_lab_research_worker NOLOGIN NOINHERIT;
GRANT pack1_lab_writer_task, pack1_lab_reviewer_task, pack1_lab_research_worker TO pack1_ci;
SQL
pg_restore --exit-on-error --single-transaction --dbname=pack1 "$work/fixture.dump"
fingerprint restored
for source in "$work"/source.*; do
  table=${source#"$work"/source.}
  cmp "$source" "$work/restored.$table"
  echo "Matched $table ($(wc -l <"$source") rows)"
done
psql -XAt -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM neon_auth."user" u JOIN account_links a ON u.id=a.auth_user_id
    JOIN players p ON p.id=a.player_id JOIN scores s ON s.player_id=p.id
    JOIN entitlement_grants g ON g.auth_user_id=u.id
    WHERE u.email='restore@example.invalid' AND s.score=80 AND g.capability='custom_corpus'
  ) OR NOT EXISTS (SELECT FROM draft_run_sessions WHERE result_persisted_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Restored relationships or completed game missing'; END IF;
END $$;
SQL
echo 'Isolated logical restore passed.'
