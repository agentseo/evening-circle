#!/bin/sh
# Writes the server's .env over ssh: the LiveKit keys and the time of the evening circle.
# Usage: send-env.sh <ssh host> <directory> <time with a zone, or "practice">
set -eu
host=${1:?ssh host}
dir=${2:?directory on the server}
at=${3:?for example 2026-12-26T23:00:00+07:00, or practice}
case $dir in *[!A-Za-z0-9/._-]*) echo "The directory may contain only letters, digits and / . _ -" >&2; exit 1 ;; esac
[ "$at" = practice ] && at=

# Put together first: a missing key must stop us before anything on the server changes.
settings=$(printf 'LIVEKIT_URL=%s\nLIVEKIT_API_KEY=%s\nLIVEKIT_API_SECRET=%s\nCIRCLE_AT=%s' \
  "${LIVEKIT_URL:?}" "${LIVEKIT_API_KEY:?}" "${LIVEKIT_API_SECRET:?}" "$at")
printf '%s\n' "$settings" | ssh "$host" "umask 077; cat > '$dir/.env.new' && mv '$dir/.env.new' '$dir/.env'"
echo "Settings are on $host"
