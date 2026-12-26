#!/bin/sh
# One entry for every step that needs the secrets, so the secret store grants them once.
# Usage: ops.sh check-livekit | ops.sh check-mail <mail server>
#        ops.sh send-env <ssh host> <directory> <time with a zone, or "practice">
set -eu
here=$(dirname "$0")
step=${1:?check-livekit, check-mail or send-env}
shift
case $step in
  check-livekit) exec node "$here/check-livekit.ts" "$@" ;;
  check-mail) exec node "$here/check-mail.ts" "$@" ;;
  send-env) exec "$here/send-env.sh" "$@" ;;
  *) echo "Unknown step: $step" >&2; exit 1 ;;
esac
