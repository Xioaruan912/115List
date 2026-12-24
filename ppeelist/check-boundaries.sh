#!/usr/bin/env bash
# Run from any directory after installing the frontend dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -B ppeelist/features.py check
python3 -B ppeelist/features_test.py
for file in AGENTS.md GEMINI.md CLAUDE.md .agents/rules/115list.md .cursor/rules/115list.mdc .github/copilot-instructions.md \
  internal/ppeelist/{,media/,organize/}AGENTS.md internal/ppeelist/organize/{verification,completion}_test.go internal/ppeelist/media/series/completion_test.go server/handles/ppeelist_completion_test.go ppeelist-web/src/pages/manage/Completion.test.tsx ppeelist-web/{,src/player/,src/media/}AGENTS.md \
  internal/ppeelist/architecture_test.go internal/ppeelist/media/architecture_test.go \
  server/handles/architecture_test.go ppeelist-web/src/architecture.test.ts; do
  test -s "$file" || { echo "Missing architecture rule or test: $file" >&2; exit 1; }
done
test -x .githooks/pre-commit || { echo "Missing executable .githooks/pre-commit" >&2; exit 1; }
if [[ -d .git ]] && [[ -z "$(git config --get core.hooksPath || true)" ]]; then
  git config core.hooksPath .githooks
fi
go test -count=1 ./internal/ppeelist/media ./internal/ppeelist/organize
go test -count=1 -run '^Test(LibraryAndRenameBoundaries|RenameBoundaryRuleHelper)$' ./internal/ppeelist
go test -count=1 -run '^Test(ServerAndDriverMediaBoundaries|Fill.*)$' ./server/handles
rm -rf server/handles/ppeelist
(cd ppeelist-web && npm test -- src/architecture.test.ts)
