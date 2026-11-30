#!/bin/sh
# Waits for GitHub Actions on the exact commit of the build branch and passes only when every run
# on that commit succeeded. tinyfab only reads CI results: it never pushes, triggers runs or merges.
# The builder pushes its own feature branch; this check fails if the pushed branch is not the
# local one. Needs `gh` signed in (gh auth login).
# Usage (in factory.yaml, at a station after build): run: "sh checks/ci.sh", timeout_s: 1200
# TINYFAB_CI_TIMEOUT_S (default 1100) and TINYFAB_CI_INTERVAL_S (default 20) tune the wait.
# TINYFAB_CI_GH names the GitHub CLI to run (default: gh on PATH).
set -eu

gh="${TINYFAB_CI_GH:-gh}"

file="${TINYFAB_UPSTREAM_BUILD_BRANCH:-${TINYFAB_OUTPUT_BRANCH:-}}"
if [ -z "$file" ] || [ ! -f "$file" ]; then echo "No branch output from the build station."; exit 2; fi
branch=$(tr -d '[:space:]' < "$file")
case "$branch" in
  "" ) echo "The branch output is empty."; exit 2 ;;
  *[!A-Za-z0-9._/-]* ) echo "Branch name \"$branch\" has unexpected characters."; exit 2 ;;
esac
if ! sha=$(git rev-parse --verify --quiet "refs/heads/$branch^{commit}"); then
  echo "Branch \"$branch\" not found. Commit your work on a local branch and output its name."
  exit 2
fi

# A network blip should not fail the work: try origin three times before giving up.
tries=0
until listed=$(git ls-remote origin "refs/heads/$branch" 2>/dev/null); do
  tries=$((tries + 1))
  if [ "$tries" -ge 3 ]; then
    echo "Could not reach origin to check branch \"$branch\" (network or sign-in). Nothing is wrong with the work itself."
    exit 2
  fi
  sleep 10
done
remote=$(printf '%s\n' "$listed" | cut -f1)
if [ -z "$remote" ]; then
  echo "Branch \"$branch\" is not on origin. Push your branch (git push -u origin $branch), never main."
  exit 1
fi
if [ "$remote" != "$sha" ]; then
  echo "origin/$branch is at ${remote%"${remote#???????}"}, but the local branch is at ${sha%"${sha#???????}"}. Push your latest commit."
  exit 1
fi

if ! command -v "$gh" >/dev/null 2>&1; then
  echo "The GitHub CLI (gh) is not installed, so CI results cannot be read. Install it and run gh auth login."
  exit 2
fi
if ! "$gh" auth status >/dev/null 2>&1; then
  echo "The GitHub CLI (gh) is not signed in. Run gh auth login."
  exit 2
fi

timeout="${TINYFAB_CI_TIMEOUT_S:-1100}"
interval="${TINYFAB_CI_INTERVAL_S:-20}"
short="${sha%"${sha#???????}"}"
start=$(date +%s)

# Prints one line per run on this commit: status, conclusion, id, url.
runs() {
  "$gh" run list --branch "$branch" --commit "$sha" --limit 50 --json headSha,status,conclusion,databaseId,url |
    node -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        for (const r of JSON.parse(s || "[]")) if (r.headSha === process.argv[1])
          console.log([r.status, r.conclusion || "-", r.databaseId, r.url].join(" "));
      });' "$sha"
}

while :; do
  list=$(runs)
  if [ -n "$list" ] && ! printf '%s\n' "$list" | grep -qv '^completed '; then break; fi
  if [ $(( $(date +%s) - start )) -ge "$timeout" ]; then
    if [ -z "$list" ]; then
      echo "No CI run found for $branch at $short after ${timeout}s. Does a workflow run on push to this branch?"
    else
      echo "CI on $branch at $short did not finish within ${timeout}s:"
      printf '%s\n' "$list"
    fi
    exit 1
  fi
  sleep "$interval"
done

failed=$(printf '%s\n' "$list" | awk '$2 != "success" && $2 != "skipped" && $2 != "neutral"')
if [ -z "$failed" ]; then
  echo "CI passed on $branch at $short:"
  printf '%s\n' "$list" | awk '{ print "  " $2 " " $4 }'
  exit 0
fi

echo "CI failed on $branch at $short:"
printf '%s\n' "$failed" | awk '{ print "  " $2 " " $4 }'
esc=$(printf '\033')
printf '%s\n' "$failed" | while read -r _ _ id _; do
  echo
  echo "Failed steps of run $id (last 60 lines):"
  "$gh" run view "$id" --log-failed 2>&1 | sed "s/$esc\[[0-9;]*m//g" | tail -n 60 || true
done
exit 1
