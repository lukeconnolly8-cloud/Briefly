#!/usr/bin/env bash
# Briefly's refresher. Runs for a few hours inside one GitHub Actions job:
# every minute it fetches the news, sends any alerts, and publishes news.json to the `data` branch.
# The branch keeps a single commit (amended each time), so the repository never grows.
# Uses only the job's own short-lived GITHUB_TOKEN; no stored keys.
set -u
LOOP_SECONDS="${LOOP_SECONDS:-19800}"   # 5h30m (a job may run up to 6h)
HEARTBEAT=600                           # publish at least every 10 min even if nothing changed
MIN_GAP=110                             # publish at most every ~2 min (keeps phones well within GitHub's free lookup limit)
END=$(( $(date +%s) + LOOP_SECONDS ))
REMOTE="${DATA_REMOTE:-https://x-access-token:${GH_TOKEN}@github.com/${GITHUB_REPOSITORY}.git}"   # DATA_REMOTE: tests only

git config --global user.name "Briefly"
git config --global user.email "briefly@users.noreply.github.com"
rm -rf .data
if ! git clone -q --depth 1 --branch data "$REMOTE" .data 2>/dev/null; then
  mkdir -p .data && git -C .data init -q -b data && git -C .data remote add origin "$REMOTE"
fi

last_push=0; last_sig=""; runs=0; pushes=0
while [ "$(date +%s)" -lt "$END" ]; do
  start=$(date +%s); runs=$((runs+1))
  if node scripts/fetch-news.mjs > .last-fetch.log 2>&1; then
    tail -n 3 .last-fetch.log
    node scripts/notify.mjs || echo "alerts failed this round (ignored)"
    sig=$(node -e 'const d=require("./site/data/news.json");process.stdout.write(require("crypto").createHash("sha1").update(JSON.stringify(d.items)).digest("hex"))')
    since=$(( start - last_push ))
    if { [ "$sig" != "$last_sig" ] && [ $since -ge $MIN_GAP ]; } || [ $since -ge $HEARTBEAT ]; then
      find .data -maxdepth 1 -type f ! -name news.json -delete   # the branch holds only the news file
      cp site/data/news.json .data/news.json
      git -C .data add -A
      if git -C .data rev-parse -q --verify HEAD >/dev/null; then
        git -C .data commit -q --amend -m "news $(date -u +%FT%TZ)"
      else
        git -C .data commit -q -m "news $(date -u +%FT%TZ)"
      fi
      ok=0
      for attempt in 1 2 3; do
        if git -C .data push -q -f origin HEAD:data 2>/dev/null; then ok=1; break; fi
        sleep $((attempt * 5))
      done
      if [ $ok = 1 ]; then last_push=$start; last_sig=$sig; pushes=$((pushes+1)); echo "published ($pushes so far)"; else echo "publish failed, will retry next round"; fi
    else
      [ "$sig" != "$last_sig" ] && echo "changes waiting (published $since s ago)" || echo "no change"
    fi
  else
    echo "fetch failed this round:"; tail -n 5 .last-fetch.log
  fi
  wait=$(( 60 - ($(date +%s) - start) )); [ $wait -gt 0 ] && sleep $wait
done
echo "Refresher finished: $runs rounds, $pushes publishes."
