#!/usr/bin/env bash
# Build a self-contained Shellular LAN host for Termux/Android (arm64).
#
# Run this on your Mac/Linux machine. It produces
#   termux/out/shl-termux.tar.gz
# which you copy to the phone and unpack inside Termux.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$ROOT/packages"
APP_BUNDLE="$ROOT/app/platforms/browser/bundle"
OUT="$ROOT/termux/out/shl-termux"
TARBALL="$ROOT/termux/out/shl-termux.tar.gz"

command -v pnpm >/dev/null 2>&1 || {
	echo "pnpm is required (corepack enable / npm i -g pnpm)." >&2
	exit 1
}

echo "==> Building protocol"
(cd "$PKG/protocol" && pnpm run build)

echo "==> Bundling CLI for Termux"
(cd "$PKG/cli" && pnpm exec tsup --config tsup.termux.config.ts)

if [ ! -f "$APP_BUNDLE/index.html" ]; then
	echo "==> Browser app bundle missing — building it (this can take a minute)"
	(cd "$ROOT/app" &&
		npx webpack --mode production --env platform=browser --env selfHosted=true)
fi

if [ ! -f "$APP_BUNDLE/index.html" ]; then
	echo "App bundle still missing at $APP_BUNDLE/index.html" >&2
	exit 1
fi

echo "==> Assembling bundle"
rm -rf "$OUT"
mkdir -p "$OUT"
cp "$PKG/cli/dist-termux/local.js" "$OUT/local.js"
cp -R "$APP_BUNDLE" "$OUT/app"
cp "$ROOT/termux/package.json" "$OUT/package.json"
cp "$ROOT/termux/install.sh" "$OUT/install.sh"
chmod +x "$OUT/install.sh"

cat >"$OUT/shl" <<'LAUNCHER'
#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
export SHELL="${SHELL:-$(command -v bash || true)}"
exec node "$ROOT/local.js" --app-dir "$ROOT/app" "$@"
LAUNCHER
chmod +x "$OUT/shl"

echo "==> Packing"
tar -C "$OUT" -czf "$TARBALL" .
echo
echo "Wrote $TARBALL"
echo
echo "Copy it to the phone:"
echo "  scp -P 8022 \"$TARBALL\" u0_a123@192.168.0.121:~/"
echo
echo "Then on the phone:"
echo "  mkdir -p ~/shl && cd ~/shl && tar xzf ~/shl-termux.tar.gz && ./install.sh && ./shl"
