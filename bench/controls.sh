#!/bin/bash
# 40 no-agent control matches (baseline brain vs baseline brain), fast mode, low priority. Noise floor + roster/side effect.
cd "$(dirname "$0")"
for s in $(seq 3001 3040); do
  [ -f results/ctl_$s.json ] && continue
  RECDIR=1 nice -n 19 node run_match.mjs ctl_$s baseline baseline $s 10 >> logs/controls.log 2>&1
done
echo done >> logs/controls.log
