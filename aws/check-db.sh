#!/bin/sh
# Integrity check of every Ergane SQLite file under a data dir: the shared ergane.db and each
# tenants/<id>.db. Prints one line per file and exits non-zero if any file fails.
#
#   sudo sh aws/check-db.sh [/srv/pantheon/ergane/data]
#
# Run it on the pantheon host (over SSM) against the live dir with the service scaled to 0, or
# against a restored copy. Without a local `sqlite3` it re-runs itself in a throwaway Debian
# container (the Amazon Linux host has docker, not always sqlite3).
set -eu

dir=${1:-/srv/pantheon/ergane/data}
[ -d "$dir" ] || { echo "no such dir: $dir" >&2; exit 2; }

if ! command -v sqlite3 >/dev/null 2>&1; then
    if [ "${ERGANE_CHECK_IN_CONTAINER:-}" = 1 ]; then echo "sqlite3 missing in container" >&2; exit 2; fi
    script=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
    exec docker run --rm -e ERGANE_CHECK_IN_CONTAINER=1 -v "$dir:/d" -v "$script:/check.sh:ro" \
        debian:trixie-slim sh -c 'apt-get update -qq && apt-get install -yqq sqlite3 >/dev/null && sh /check.sh /d'
fi

start=$(date +%s)
total=0
bad=0
check() {
    total=$((total + 1))
    # integrity_check reads every page; foreign_key_check catches rows orphaned by a bad restore.
    out=$(sqlite3 "$1" "PRAGMA integrity_check; PRAGMA foreign_key_check;" 2>&1) || out="open failed: $out"
    if [ "$out" = "ok" ]; then
        echo "ok    $1"
    else
        bad=$((bad + 1))
        echo "FAIL  $1: $(echo "$out" | head -3 | tr '\n' ' ')"
    fi
    for side in "$1-wal" "$1-shm"; do
        [ -f "$side" ] && echo "      $(basename "$side") present ($(wc -c < "$side") bytes)"
    done
    return 0
}

[ -f "$dir/ergane.db" ] && check "$dir/ergane.db" || echo "note: no $dir/ergane.db"
if [ -d "$dir/tenants" ]; then
    for f in "$dir"/tenants/*.db; do
        [ -e "$f" ] || continue
        check "$f"
    done
fi
echo "$total files, $bad failed, $(( $(date +%s) - start ))s"
[ "$bad" -eq 0 ]
