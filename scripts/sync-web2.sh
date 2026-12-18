#!/usr/bin/env bash
set -euo pipefail

# Sync apps/web2 as a mechanical copy of apps/web from a Uno Work 2.0 commit,
# record SOURCE_COMMIT, and apply every *.patch in apps/web2.patches/.
#
# Usage: scripts/sync-web2.sh <commit>

REPO_ROOT="$(git rev-parse --show-toplevel)"
COMMIT_ARG="${1:-}"

if [[ -z "$COMMIT_ARG" ]]; then
  if [[ -f "$REPO_ROOT/apps/web2/SOURCE_COMMIT" ]]; then
    COMMIT_ARG="$(tr -d '[:space:]' < "$REPO_ROOT/apps/web2/SOURCE_COMMIT")"
  else
    echo "Usage: $0 <commit>" >&2
    exit 1
  fi
fi

FULL_SHA="$(git -C "$REPO_ROOT" rev-parse --verify "${COMMIT_ARG}^{commit}")"

TMPDIR_WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$TMPDIR_WORK"
}
trap cleanup EXIT

git -C "$REPO_ROOT" archive "$FULL_SHA" apps/web | tar -x -C "$TMPDIR_WORK"

if [[ ! -d "$TMPDIR_WORK/apps/web" ]]; then
  echo "Error: apps/web not found in commit $FULL_SHA" >&2
  exit 1
fi

TARGET_DIR="$REPO_ROOT/apps/web2"
PRESERVE_DIR="$TMPDIR_WORK/preserve"
mkdir -p "$PRESERVE_DIR"

# Preserve local untracked dependency/build dirs across re-sync so repeated runs
# do not wipe installed node_modules or turbo cache.
for keep in node_modules .turbo dist dist-lite; do
  if [[ -e "$TARGET_DIR/$keep" ]]; then
    mv "$TARGET_DIR/$keep" "$PRESERVE_DIR/$keep"
  fi
done

rm -rf "$TARGET_DIR"
mv "$TMPDIR_WORK/apps/web" "$TARGET_DIR"

for keep in node_modules .turbo dist dist-lite; do
  if [[ -e "$PRESERVE_DIR/$keep" ]]; then
    mv "$PRESERVE_DIR/$keep" "$TARGET_DIR/$keep"
  fi
done

printf '%s\n' "$FULL_SHA" > "$TARGET_DIR/SOURCE_COMMIT"

PATCH_DIR="$REPO_ROOT/apps/web2.patches"
if [[ -d "$PATCH_DIR" ]]; then
  while IFS= read -r patch_file; do
    [[ -z "$patch_file" ]] && continue
    echo "Applying $(basename "$patch_file")..."
    git -C "$REPO_ROOT" apply --whitespace=nowarn "$patch_file"
  done < <(LC_ALL=C find "$PATCH_DIR" -maxdepth 1 -type f -name '*.patch' | LC_ALL=C sort)
fi

echo "Synced apps/web2 from $FULL_SHA"
