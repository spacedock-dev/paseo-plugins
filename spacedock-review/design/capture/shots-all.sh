#!/bin/bash
# Usage: shots-all.sh <outdir>
# Needs PASEO_AGENT_URL (see shots.mjs). A first run on a fresh profile can miss the consent dialog, so retry once.
for s in light dark; do for w in narrow wide; do
  for try in 1 2; do
    SCHEME=$s WIDTH=$w OUT=$1 timeout 250 node "$(dirname "$0")/shots.mjs" 2>&1 | grep -q "^ok" && { echo "ok $s $w"; break; }
    [ $try = 2 ] && echo "failed $s $w"
  done
done; done
