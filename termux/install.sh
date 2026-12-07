#!/usr/bin/env bash
# Run this inside Termux after extracting the tarball.
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f local.js ] || [ ! -f app/index.html ]; then
	echo "This directory doesn't look like the Shellular Termux bundle." >&2
	echo "Extract shl-termux.tar.gz here first, then re-run ./install.sh." >&2
	exit 1
fi

case "$(uname -m)" in
	aarch64 | arm64) ;;
	*)
		echo "Warning: this bundle targets Android arm64 (aarch64); you have $(uname -m)." >&2
		echo "node-pty will not be installed for this architecture." >&2
		;;
esac

echo "==> Installing Node.js (Termux package)"
pkg install -y nodejs >/dev/null
node -v

# Termux's node-gyp needs this if a native module ever falls back to compiling
# from source. Harmless when the prebuilt binary is used.
export GYP_DEFINES="android_ndk_path=''"

echo "==> Installing runtime dependency (prebuilt node-pty for android-arm64)"
npm install --omit=dev --no-audit --no-fund

cat >shl <<'LAUNCHER'
#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
export SHELL="${SHELL:-$(command -v bash || true)}"
exec node "$ROOT/local.js" --app-dir "$ROOT/app" "$@"
LAUNCHER
chmod +x shl

echo
echo "Done. Start the server with:"
echo
echo "  ./shl                 # serve your Termux home directory"
echo "  ./shl --dir ~/projects --port 8088"
echo
echo "Then open the printed https://<phone-lan-ip>:8088 URL in your phone's browser."
