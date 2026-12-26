#!/bin/sh
# Writes the server's .env over ssh: the LiveKit keys and the time of the evening circle.
# Usage: send-env.sh <ssh host> <time with a zone, or "practice">
set -eu
host=${1:?ssh host}
at=${2:?for example 2026-12-26T23:00:00+07:00, or practice}
[ "$at" = practice ] && at=
{
  printf 'LIVEKIT_URL=%s\n' "$LIVEKIT_URL"
  printf 'LIVEKIT_API_KEY=%s\n' "$LIVEKIT_API_KEY"
  printf 'LIVEKIT_API_SECRET=%s\n' "$LIVEKIT_API_SECRET"
  printf 'CIRCLE_AT=%s\n' "$at"
} | ssh "$host" 'umask 077; mkdir -p ~/evening-circle && cat > ~/evening-circle/.env.new && mv ~/evening-circle/.env.new ~/evening-circle/.env'
echo "Settings are on $host"
