#!/usr/bin/env bash
# Build the ppeelist OpenList binary from this checkout.
# Usage: bash ppeelist/build.sh [out-dir]   (default: /root/build/openlist-ppeelist)
#   OPENLIST_UI=ppeelist (default)  embed the site's own front end built from ppeelist-web/
#   OPENLIST_UI=official            embed the official OpenList-Frontend release instead
#   (PPEELIST_UI / TGVIO_UI still work as aliases)
# Explicit official builds also keep a verified copy in <out-dir>/web.
set -Eeuo pipefail
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out=${1:-/root/build/openlist-ppeelist}
ui=${OPENLIST_UI:-${PPEELIST_UI:-${TGVIO_UI:-ppeelist}}}
web_version=v4.2.6
web_sha256=eb620950a07dd081c5470a91361bde018ffd6a3cefb5b9a11b0f24f07960b444
export PATH=/usr/local/go/bin:/root/.local/bin:$PATH
commit=$(git -C "$repo" rev-parse --short HEAD)
[[ -z "$(git -C "$repo" status --porcelain)" ]] || { echo "working tree is not clean" >&2; exit 2; }
trap 'git -C "$repo" checkout -q -- public/dist && git -C "$repo" clean -fdq public/dist' EXIT
case "$ui" in
    ppeelist|tgvio)
        for rule in AGENTS.md GEMINI.md CLAUDE.md .agents/rules/115list.md .cursor/rules/115list.mdc .github/copilot-instructions.md \
            internal/ppeelist/{,media/,organize/}AGENTS.md internal/ppeelist/organize/verification_test.go ppeelist-web/{,src/player/,src/media/}AGENTS.md server/handles/architecture_test.go; do
            test -s "$repo/$rule" || { echo "Missing architecture rule: $rule" >&2; exit 1; }
        done
        test -x "$repo/.githooks/pre-commit" || { echo "Missing executable .githooks/pre-commit" >&2; exit 1; }
        (cd "$repo" && go test -count=1 ./internal/ppeelist/media ./internal/ppeelist/organize && go test -count=1 -run '^Test(LibraryAndRenameBoundaries|RenameBoundaryRuleHelper)$' ./internal/ppeelist && go test -count=1 -run '^TestServerAndDriverMediaBoundaries$' ./server/handles && rm -rf "$repo/server/handles/ppeelist")
        rm -rf "$repo/public/dist" && mkdir -p "$repo/public/dist"
        bash "$repo/ppeelist/prepare-web.sh" "$out/web/ppeelist-assets"
        label="ppeelist-$commit"
        ;;
    official)
        rm -rf "$repo/public/dist" && mkdir -p "$repo/public/dist"
        mkdir -p "$out/web"
        dist="$out/web/openlist-frontend-dist-$web_version.tar.gz"
        if [[ ! -f "$dist" ]]; then
            curl -fsSL -o "$dist" "https://github.com/OpenListTeam/OpenList-Frontend/releases/download/$web_version/openlist-frontend-dist-$web_version.tar.gz"
        fi
        echo "$web_sha256  $dist" | sha256sum -c --quiet
        official="$out/web/official-$web_version"
        if [[ ! -f "$official/index.html" ]]; then
            rm -rf "$official" && mkdir -p "$official" && tar -xzf "$dist" -C "$official"
        fi
        tar -xzf "$dist" -C "$repo/public/dist"
        label="$web_version"
        ;;
    *) echo "OPENLIST_UI must be ppeelist or official" >&2; exit 2 ;;
esac
pkg=github.com/OpenListTeam/OpenList/v4/internal/conf
mkdir -p "$out"
(cd "$repo" && go build -tags=jsoniter -o "$out/openlist-$commit" -ldflags="-s -w \
    -X '$pkg.GitCommit=$commit' -X '$pkg.Version=v4.2.7-ppeelist' -X '$pkg.WebVersion=$label'" .)
"$out/openlist-$commit" version
echo "built: $out/openlist-$commit (ui: $ui)"
