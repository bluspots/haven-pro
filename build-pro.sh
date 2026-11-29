#!/bin/bash
# Haven Pro prototype regeneration pipeline — mirrors the Customer App's
# build.sh convention exactly (same sync rule, same rationale).
#
# Regenerates prototype-pro.html from home_services_pro_app.jsx as a single
# self-contained file: no external <script src="*.jsx"> reference. That
# external-reference approach is what caused the blank-screen bug — Babel
# fetches an external .jsx via XHR at runtime, which silently fails under
# file:// (double-clicked HTML) and on hosts that don't serve the sibling
# file. Inlining removes the failure mode entirely.
#
# home_services_pro_app.jsx keeps `import React, {...} from "react"` and
# `export default function HavenProApp(){` so it stays portable to a real
# bundler-based project. Neither line is valid inside a plain
# <script type="text/babel"> tag (no module loader, React is already a
# global from the CDN tag). This script strips exactly those two lines.
# Phase 3 Modularization — Step 7: backend adapter extraction (behavior-identical).
set -e
cd "$(dirname "$0")"

SRC="home_services_pro_app.jsx"
OUT="prototype-pro.html"
OUT_INDEX="index.html"

# Ordered list of source files to concatenate (behavior-identical; includes Step 7 backend_adapter).
# See Customer docs: PHASE3_MODULARIZATION_ORDER.md — Step 7 (Pro).
SOURCE_FILES=("locked_constants.js" "pure_helpers.js" "sim_seeds.js" "theme_tokens.js" "geocode.js" "backend_adapter.js" "job_signal.js" "pro_live_updates.js" "pro_maps.js" "pro_live_location.js" "pro_live_session.js" "pro_native_location.js" "$SRC")

# Concatenate in order, then apply the existing strip/rename transforms.
BODY=$(cat "${SOURCE_FILES[@]}" | grep -v '^import React' | sed 's/^export default function HavenProApp/function HavenProApp/')

cat _shell_pre_pro.txt > "$OUT"
echo "$BODY" >> "$OUT"
cat _shell_post_pro.txt >> "$OUT"

echo "Built $OUT ($(wc -l < "$OUT") lines)"

# Publish index.html (the GitHub Pages entrypoint) as the production page:
# the same page with its JSX compiled ahead of time, no Babel, and production
# React. See tools/compile_html.js. Needs `npm install` (esbuild).
node tools/compile_html.js "$OUT" "$OUT_INDEX"
