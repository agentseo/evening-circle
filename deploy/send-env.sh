#!/bin/sh
# Writes the server's .env over ssh: the LiveKit keys, the mailbox, the time of the evening circle and, if there are any, the Google keys.
# PUBLIC_URL and MAIL_HOST are not secret and belong in the server's compose file.
# Usage: send-env.sh <ssh host> <directory> <time with a zone, or "practice">
set -eu
host=${1:?ssh host}
dir=${2:?directory on the server}
at=${3:?for example 2026-12-26T23:00:00+07:00, or practice}
case $dir in *[!A-Za-z0-9/._-]*) echo "The directory may contain only letters, digits and / . _ -" >&2; exit 1 ;; esac
[ "$at" = practice ] && at=

# The two are easily swapped when they are pasted.
case ${GOOGLE_CLIENT_ID:-} in ''|*.apps.googleusercontent.com) ;; *) echo "GOOGLE_CLIENT_ID does not look like a client id" >&2; exit 1 ;; esac
case ${GOOGLE_CLIENT_SECRET:-} in *.apps.googleusercontent.com) echo "GOOGLE_CLIENT_SECRET holds a client id" >&2; exit 1 ;; esac

# Put together first: a missing key must stop us before anything on the server changes.
# In single quotes compose changes nothing else in a value.
case ${MAIL_PASSWORD:?} in *\'* | *\\* | *'${'*) echo "The mail password may not contain ', \\ or \${" >&2; exit 1 ;; esac
settings=$(printf "LIVEKIT_URL='%s'\nLIVEKIT_API_KEY='%s'\nLIVEKIT_API_SECRET='%s'\nMAIL_USER='%s'\nMAIL_PASSWORD='%s'\nOWNER_EMAIL='%s'\nCIRCLE_AT='%s'\nGOOGLE_CLIENT_ID='%s'\nGOOGLE_CLIENT_SECRET='%s'" \
  "${LIVEKIT_URL:?}" "${LIVEKIT_API_KEY:?}" "${LIVEKIT_API_SECRET:?}" "${MAIL_USER:?}" "$MAIL_PASSWORD" "${OWNER_EMAIL:?}" "$at" "${GOOGLE_CLIENT_ID:-}" "${GOOGLE_CLIENT_SECRET:-}")
printf '%s\n' "$settings" | ssh "$host" "umask 077; cat > '$dir/.env.new' && mv '$dir/.env.new' '$dir/.env'"
echo "Settings are on $host"
