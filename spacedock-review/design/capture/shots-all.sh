#!/bin/bash
# Usage: shots-all.sh <outdir>
# Needs PASEO_AGENT_URL (see shots.mjs). A first run on a fresh profile can miss the consent dialog, so retry once.
# Each capture's own output stays visible; the script exits non-zero if any capture still fails after its retry.
failed=0
for s in light dark; do for w in narrow wide; do
  for try in 1 2; do
    if SCHEME=$s WIDTH=$w OUT=$1 timeout 250 node "$(dirname "$0")/shots.mjs"; then break; fi
    echo "capture $s $w failed (try $try)" >&2
    [ $try = 2 ] && failed=1
  done
done; done
exit $failed
