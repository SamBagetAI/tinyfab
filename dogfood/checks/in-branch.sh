#!/bin/sh
# Runs a command in a temporary checkout of the branch named in the `branch` output,
# so checks test the submitted work, not whatever is checked out in your folder.
# Usage (in factory.yaml): run: "sh checks/in-branch.sh npm test"
set -eu

file="${TINYFAB_OUTPUT_BRANCH:?no branch output}"
branch=$(tr -d '[:space:]' < "$file")
case "$branch" in
  "" ) echo "The branch output is empty."; exit 2 ;;
  *[!A-Za-z0-9._/-]* ) echo "Branch name \"$branch\" has unexpected characters."; exit 2 ;;
esac
if ! git rev-parse --verify --quiet "refs/heads/$branch" >/dev/null; then
  echo "Branch \"$branch\" not found. Commit your work on a local branch and output its name."
  exit 2
fi

top=$(git rev-parse --show-toplevel)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/tinyfab-check.XXXXXX")
cleanup() { git -C "$top" worktree remove --force "$tmp" >/dev/null 2>&1 || rm -rf "$tmp"; }
trap cleanup EXIT

git -C "$top" worktree add --detach --quiet "$tmp" "refs/heads/$branch"
# Reuse this folder's node_modules when the branch has the same dependencies; install them when it changed them.
if ! git -C "$top" diff --quiet HEAD "refs/heads/$branch" -- package.json package-lock.json 2>/dev/null && [ -f "$tmp/package-lock.json" ]; then
  (cd "$tmp" && npm ci --silent --no-audit --no-fund) || { echo "npm ci failed in the checkout of $branch."; exit 1; }
elif [ -d "$top/node_modules" ] && [ ! -e "$tmp/node_modules" ]; then
  ln -s "$top/node_modules" "$tmp/node_modules"
fi
cd "$tmp"
"$@"
