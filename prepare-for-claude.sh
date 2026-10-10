#!/bin/bash
set -e

OUTPUT_NAME="claude_handoff_$(basename "$PWD")_$(date +%Y%m%d_%H%M%S).zip"
WIN_USER=$(ls /mnt/c/Users/ | grep -v -E "Public|Default|Default User|All Users|desktop.ini" | head -n 1)
WIN_DESKTOP="/mnt/c/Users/$WIN_USER/Desktop"

if [ ! -d "$WIN_DESKTOP" ]; then
    echo "Could not auto-detect desktop. Enter Windows username:"
    read -r MANUAL_USER
    WIN_DESKTOP="/mnt/c/Users/$MANUAL_USER/Desktop"
fi

DEST_PATH="$WIN_DESKTOP/$OUTPUT_NAME"
TEMP_DIR=$(mktemp -d)
BUNDLE_DIR="$TEMP_DIR/project_bundle"
mkdir -p "$BUNDLE_DIR"

echo "Generating directory map..."
if command -v tree &> /dev/null; then
    tree -I "node_modules|.git|dist|build|.next|.cache|venv|__pycache__" --dirsfirst > "$BUNDLE_DIR/PROJECT_MAP.txt"
else
    find . -maxdepth 3 -not -path '*/.*' -not -path './node_modules*' > "$BUNDLE_DIR/PROJECT_MAP.txt"
fi

if [ -d ".git" ]; then
    echo "Extracting git logs..."
    git log -n 15 --oneline > "$BUNDLE_DIR/RECENT_CHANGES.txt"
    git status -s >> "$BUNDLE_DIR/RECENT_CHANGES.txt"
fi

echo "Compressing project..."
zip -r "$DEST_PATH" . \
    -x "node_modules/*" \
    -x ".git/*" \
    -x "dist/*" \
    -x "build/*" \
    -x ".next/*" \
    -x ".cache/*" \
    -x "venv/*" \
    -x "__pycache__/*" \
    -x "*.zip"

zip -u "$DEST_PATH" "$BUNDLE_DIR/PROJECT_MAP.txt" "$BUNDLE_DIR/RECENT_CHANGES.txt" 2>/dev/null || true
rm -rf "$TEMP_DIR"

echo "Ready on Windows Desktop: $DEST_PATH"
