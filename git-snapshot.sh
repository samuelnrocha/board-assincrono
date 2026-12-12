#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA_DIR="${1:-$SCRIPT_DIR/data}"

[ -d "$DATA_DIR/.git" ] || exit 0
[ -f "$DATA_DIR/board.excalidraw" ] || exit 0

git -C "$DATA_DIR" add board.excalidraw
if ! git -C "$DATA_DIR" diff --cached --quiet; then
  git -C "$DATA_DIR" commit -m "board: snapshot $(date -Iseconds)"
fi
