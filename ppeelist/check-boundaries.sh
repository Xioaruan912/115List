#!/usr/bin/env bash
# Run from any directory after installing the frontend dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
for file in AGENTS.md GEMINI.md CLAUDE.md .agents/rules/115list.md .cursor/rules/115list.mdc .github/copilot-instructions.md \
  internal/ppeelist/{,media/}AGENTS.md ppeelist-web/{,src/player/,src/media/}AGENTS.md \
  internal/ppeelist/architecture_test.go internal/ppeelist/media/architecture_test.go ppeelist-web/src/architecture.test.ts; do
  test -s "$file" || { echo "Missing architecture rule or test: $file" >&2; exit 1; }
done
go test -count=1 ./internal/ppeelist/media
go test -count=1 -run '^Test(LibraryAndRenameBoundaries|RenameBoundaryRuleHelper)$' ./internal/ppeelist
(cd ppeelist-web && npm test -- src/architecture.test.ts)
