#!/bin/sh
# Runs the end-to-end tests against the real image and a throwaway Postgres, all removed afterwards.
set -eu
cd "$(dirname "$0")/.."

export TEST_NAME="fnporch-test-$$"
export TEST_IMAGE="${TEST_IMAGE:-fnporch:test}"
export TEST_POSTGRES_PORT="${TEST_POSTGRES_PORT:-3999}"
export FUNCTIONS_DB_PASSWORD="test-only"

clean_up() {
  docker ps -aq --filter "label=fnporch-test=$TEST_NAME" | xargs docker rm -f >/dev/null 2>&1 || true
  docker network rm "$TEST_NAME" >/dev/null 2>&1 || true
}
trap clean_up EXIT INT TERM

bun run build >/dev/null
docker build -q -t "$TEST_IMAGE" . >/dev/null
docker network create "$TEST_NAME" >/dev/null
docker run -d --name "$TEST_NAME-postgres" --label "fnporch-test=$TEST_NAME" \
  --network "$TEST_NAME" --network-alias postgres -p "127.0.0.1:$TEST_POSTGRES_PORT:5432" \
  --tmpfs /var/lib/postgresql \
  -e PGDATA=/var/lib/postgresql/test \
  -e POSTGRES_PASSWORD=test-only -e FUNCTIONS_DB_PASSWORD \
  -v "$PWD/examples/quickstart/init.sql:/docker-entrypoint-initdb.d/init.sql:ro" \
  "${TEST_POSTGRES_IMAGE:-postgres:18-alpine}" >/dev/null

tries=0
until docker exec "$TEST_NAME-postgres" pg_isready -q -h 127.0.0.1 -U postgres; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { docker logs "$TEST_NAME-postgres"; exit 1; }
  sleep 1
done

bun test server/test "$@"
