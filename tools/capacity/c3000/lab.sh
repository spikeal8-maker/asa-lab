#!/usr/bin/env bash
# Only a clean, disposable Linux runner. No Compose, mounts, sites or shared DB.
set -euo pipefail
umask 077
case "${1:-}" in
  smoke|tournament|browser-smoke|host) ;;
  *) echo 'Choose smoke, tournament, browser-smoke or host' >&2; exit 1 ;;
esac
test -f apps/api/dist/app.factory.js
test -z "$(git status --porcelain --untracked-files=no)"
test -z "${DOCKER_HOST:-}"
test "$(docker context show)" = default
test "$(docker context inspect default --format '{{.Endpoints.docker.Host}}')" = unix:///var/run/docker.sock
node -e 'const net=require("node:net");for (const port of [4612,5432,19000]) {const s=net.createServer();s.listen(port,"127.0.0.1",()=>s.close())}'
key() { node -p "require('node:crypto').randomBytes($1).toString('hex')"; }
token=$(key 16)
dbpass=$(key 16)
appass=$(key 16)
objectpass=$(key 20)
pgid=
objid=
cleanup() {
  for id in "$objid" "$pgid"; do
    if [[ "$id" =~ ^[0-9a-f]{64}$ ]] && [[ "$(docker inspect --format '{{index .Config.Labels "asa.c3000"}}' "$id")" == "$token" ]]; then
      docker rm -fv "$id" >/dev/null
    fi
  done
}
trap cleanup EXIT
trap 'exit 130' INT TERM
image="asa-c3000-minio:$(git rev-parse --short=12 HEAD)"
docker build -q -f infra/minio/Dockerfile -t "$image" .
pgid=$(docker run -d --label "asa.c3000=$token" -p 127.0.0.1:5432:5432 \
  -e POSTGRES_DB=asa_c3000_test -e POSTGRES_PASSWORD="$dbpass" postgres:17.7)
objid=$(docker run -d --label "asa.c3000=$token" -p 127.0.0.1:19000:9000 \
  -e MINIO_ROOT_USER=capacity-lab -e MINIO_ROOT_PASSWORD="$objectpass" "$image" server /data)
for attempt in {1..60}; do
  if docker exec "$pgid" pg_isready -h 127.0.0.1 -U postgres -d asa_c3000_test >/dev/null &&
    curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:19000/minio/health/ready >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$pgid" pg_isready -h 127.0.0.1 -U postgres -d asa_c3000_test
docker exec "$objid" mc alias set bench http://127.0.0.1:9000 capacity-lab "$objectpass"
docker exec "$objid" mc mb bench/capacity-fixture
env -i HOME="$HOME" PATH="$PATH" MIGRATION_DATABASE_URL="postgresql://postgres:$dbpass@127.0.0.1:5432/asa_c3000_test" \
 MIGRATION_CONFIRM=APPLY:asa_c3000_test MIGRATION_EXPECT_DATABASE=asa_c3000_test node tools/migrate.mjs --apply
printf "ALTER ROLE asalab_app WITH LOGIN PASSWORD '%s';\n" "$appass" | docker exec -i "$pgid" psql -U postgres -d asa_c3000_test -v ON_ERROR_STOP=1
env -i HOME="$HOME" PATH="$PATH" NODE_ENV=test ASA_C3000=disposable \
 APP_DATABASE_URL="postgresql://asalab_app:$appass@127.0.0.1:5432/asa_c3000_test" \
 ASA_BLOCKS_RUNTIME_ORIGIN=http://127.0.0.1:4612 ASA_BLOCKS_RUNTIME_SIGNING_KEY="$(key 32)" \
 ASA_OBJECT_STORAGE_ENDPOINT=http://127.0.0.1:19000 ASA_OBJECT_STORAGE_BUCKET=capacity-fixture \
 ASA_OBJECT_STORAGE_ACCESS_KEY=capacity-lab ASA_OBJECT_STORAGE_SECRET_KEY="$objectpass" \
 ASA_OBJECT_STORAGE_REGION=us-east-1 ASA_OBJECT_STORAGE_FORCE_PATH_STYLE=true \
 node tools/capacity/c3000/index.mjs "$@"
