#!/usr/bin/env bash
# Usage: ./screenshots/capture-ios.sh <zone> <filename>
# zone: consumer | coach
# Example: ./screenshots/capture-ios.sh consumer 01-dashboard

DEVICE="C6194D44-BDEA-4C55-A248-AAD668168D40"  # iPhone 17 Pro Max
ZONE="${1:-consumer}"
NAME="${2:-screenshot}"
OUT="$(dirname "$0")/ios/${ZONE}/${NAME}.png"

xcrun simctl io "$DEVICE" screenshot "$OUT" && echo "Saved: $OUT"
