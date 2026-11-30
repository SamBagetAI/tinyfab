#!/bin/sh
# Writes the diff of the branch named in the `branch` output to the `diff` output, so the stored
# diff is always the real change, not what the agent pasted.
# Usage (in factory.yaml): run: "sh checks/diff.sh main" (optional: --max-chars 80000). Lockfiles are not counted.
set -eu

base="${1:?usage: diff.sh <base branch> [--max-chars N]}"
max=80000
if [ "${2:-}" = "--max-chars" ]; then max="${3:?--max-chars needs a number}"; fi
case "$max" in "" | *[!0-9]* ) echo "--max-chars must be a number, got \"$max\"."; exit 2 ;; esac

file="${TINYFAB_OUTPUT_BRANCH:?no branch output}"
if [ -z "${TINYFAB_OUTPUT_DIFF:-}" ]; then
  echo "No path for the diff output. Give this station an optional output: { name: diff, kind: diff, required: false }."
  echo "If it already has one, the tinyfab server is probably older than this factory: run npm run build and restart tinyfab serve."
  exit 2
fi
out="$TINYFAB_OUTPUT_DIFF"
branch=$(tr -d '[:space:]' < "$file")
case "$branch" in
  "" ) echo "The branch output is empty."; exit 2 ;;
  *[!A-Za-z0-9._/-]* ) echo "Branch name \"$branch\" has unexpected characters."; exit 2 ;;
esac
for ref in "$base" "$branch"; do
  if ! git rev-parse --verify --quiet "refs/heads/$ref" >/dev/null; then
    echo "Branch \"$ref\" not found. Commit your work on a local branch and output its name."
    exit 2
  fi
done

tmp="$out.tmp"
# Lockfiles are left out: they are generated, reviewers do not read them, and they would eat the size limit.
git diff "refs/heads/$base...refs/heads/$branch" -- ':(top)' ':(top,exclude)package-lock.json' ':(top,exclude)pnpm-lock.yaml' ':(top,exclude)yarn.lock' > "$tmp"
chars=$(wc -c < "$tmp" | tr -d '[:space:]')
if [ "$chars" -eq 0 ]; then
  rm -f "$tmp"
  echo "Branch \"$branch\" has no changes from \"$base\". Commit your work on the branch."
  exit 1
fi
if [ "$chars" -gt "$max" ]; then
  rm -f "$tmp"
  echo "The diff of \"$branch\" is $chars chars, over the limit of $max. Split the work into smaller tasks."
  exit 1
fi
mv "$tmp" "$out"
echo "Diff of $branch against $base: $chars chars."
