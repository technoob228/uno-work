#!/usr/bin/env bash
set -euo pipefail

# Sync apps/web2 as a mechanical copy of apps/web from a Uno Work 2.0 commit,
# record SOURCE_COMMIT, and apply every *.patch in apps/web2.patches/.
#
# Staging is fully atomic: extraction and patch application run in a temporary
# directory on the same filesystem, and apps/web2 is replaced only after every
# patch applies cleanly. Stale build outputs and caches (dist, dist-lite,
# .turbo, *.tsbuildinfo, node_modules/.vite, node_modules/.cache) are discarded.
#
# Usage: scripts/sync-web2.sh [commit]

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

PATCH_DIR="$REPO_ROOT/apps/web2.patches"
if [[ ! -d "$PATCH_DIR" ]]; then
  echo "Error: patch directory not found: $PATCH_DIR" >&2
  exit 1
fi

shopt -s nullglob
RAW_PATCHES=("$PATCH_DIR"/*.patch)
shopt -u nullglob

if [[ "${#RAW_PATCHES[@]}" -eq 0 ]]; then
  echo "Error: no *.patch files found in $PATCH_DIR" >&2
  exit 1
fi

SORTED_PATCHES="$(printf '%s\n' "${RAW_PATCHES[@]}" | LC_ALL=C sort)"
PATCH_FILES=()
while IFS= read -r patch_line; do
  [[ -n "$patch_line" ]] && PATCH_FILES+=("$patch_line")
done <<< "$SORTED_PATCHES"

if [[ "${#PATCH_FILES[@]}" -eq 0 ]]; then
  echo "Error: no *.patch files found in $PATCH_DIR" >&2
  exit 1
fi

TARGET_DIR="$REPO_ROOT/apps/web2"
STAGE_ROOT="$(mktemp -d "$REPO_ROOT/apps/.web2-sync.XXXXXX")"
STAGED_WEB2="$STAGE_ROOT/apps/web2"
BACKUP_DIR="$STAGE_ROOT/backup-web2"
SWAP_ACTIVE=0

cleanup() {
  local rc=$?
  if [[ "$SWAP_ACTIVE" -eq 1 && -d "$BACKUP_DIR" && ! -e "$TARGET_DIR" ]]; then
    if [[ -e "$STAGED_WEB2/node_modules" && ! -e "$BACKUP_DIR/node_modules" ]]; then
      mv "$STAGED_WEB2/node_modules" "$BACKUP_DIR/node_modules" || true
    fi
    mv "$BACKUP_DIR" "$TARGET_DIR" || true
  fi
  rm -rf "$STAGE_ROOT"
  exit "$rc"
}
trap cleanup EXIT

# Initialize an isolated git repo in STAGE_ROOT so `git apply` never walks up
# to REPO_ROOT and can only modify files under STAGE_ROOT/apps/web2.
git init -q "$STAGE_ROOT"

git -C "$REPO_ROOT" archive "$FULL_SHA" apps/web | tar -x -C "$STAGE_ROOT"

if [[ ! -d "$STAGE_ROOT/apps/web" ]]; then
  echo "Error: apps/web not found in commit $FULL_SHA" >&2
  exit 1
fi

mv "$STAGE_ROOT/apps/web" "$STAGED_WEB2"
printf '%s\n' "$FULL_SHA" > "$STAGED_WEB2/SOURCE_COMMIT"

for patch_file in "${PATCH_FILES[@]}"; do
  if [[ ! -f "$patch_file" ]]; then
    echo "Error: patch is not a regular file: $patch_file" >&2
    exit 1
  fi
  echo "Applying $(basename "$patch_file")..."
  git -C "$STAGE_ROOT" apply --whitespace=nowarn "$patch_file"
done

# All patches succeeded. Now swap apps/web2 atomically, preserving node_modules
# while discarding build outputs (dist, dist-lite) and build caches (.turbo,
# tsbuildinfo, vite/bundler caches).
if [[ -e "$TARGET_DIR" ]]; then
  if [[ -e "$TARGET_DIR/node_modules" ]]; then
    rm -rf \
      "$TARGET_DIR/node_modules/.vite" \
      "$TARGET_DIR/node_modules/.cache" \
      "$TARGET_DIR/node_modules/.tmp"
    mv "$TARGET_DIR/node_modules" "$STAGED_WEB2/node_modules"
  fi
  mv "$TARGET_DIR" "$BACKUP_DIR"
  SWAP_ACTIVE=1
fi

mv "$STAGED_WEB2" "$TARGET_DIR"
SWAP_ACTIVE=0

echo "Synced apps/web2 from $FULL_SHA"
