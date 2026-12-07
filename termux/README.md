# Shellular on Termux (Android)

Run the **LAN-only** Shellular host (`shellular-local`) inside Termux on your
phone, then open it in the phone's browser. No relay, no account — everything
stays on your LAN.

This is a self-contained bundle: a single bundled `local.js`, the browser app,
and one prebuilt native module (`node-pty` for Android arm64). No compiler,
clang, or Python needed on the phone.

## 1. Build the bundle (on your Mac)

```bash
./termux/build.sh
```

That produces `termux/out/shl-termux.tar.gz` (~20 MB, mostly the browser app
bundle).

## 2. Copy it to the phone

From your Mac (same SSH you already use):

```bash
scp -P 8022 termux/out/shl-termux.tar.gz u0_a123@192.168.0.121:~/
```

## 3. Install and run (in Termux)

```bash
mkdir -p ~/shl && cd ~/shl
tar xzf ~/shl-termux.tar.gz
./install.sh
./shl
```

`./shl` prints a banner with:

- a URL like `https://192.168.0.121:8088`
- a pairing code

## 4. Use it from the browser

On the phone (or any device on the same Wi-Fi), open the printed URL:

1. Accept the self-signed certificate warning once.
2. In the app: **Settings → Server → Base domain** = `<phone-lan-ip>:8088`.
3. Connect with the printed pairing code (paste it, don't scan).

## Options

```bash
./shl                      # serve your Termux home dir
./shl --dir ~/projects     # expose a specific directory
./shl --port 8088          # change the port
```

Keep it running after the SSH session/termux closes:

```bash
pkg install tmux
tmux new -s shl './shl'
# detach with Ctrl-b then d
```

## How it works

- `local.js` is `packages/cli/src/local.ts` bundled by
  `packages/cli/tsup.termux.config.ts`. All pure-JS dependencies (including the
  workspace protocol package, chalk, ws, zod, libsodium, …) are inlined.
- Only `node-pty` stays external, because it is native. It is installed from
  the Termux-friendly prebuilt fork `@mmmbuto/node-pty-android-arm64`, aliased
  to `node-pty`.
- `better-sqlite3` and `@ff-labs/fff-node` are loaded lazily and are **not**
  installed. That only disables Grok session indexing and the fuzzy project
  search; the terminal, files, ports, proxy, sysmon and the app all work.
- `process.platform` is `android` in Termux, so host OS features that are
  `linux`-only (battery stats, port listing via lsof) are simply unavailable.

## Troubleshooting

- **`node-pty` fails to load**: confirm you're on an arm64 device
  (`uname -m` → `aarch64`). The prebuilt module is arm64/bionic only.
- **Port already in use**: `./shl --port 8099`.
- **Cannot reach it from the phone browser**: make sure you used the LAN IP the
  banner printed, not `localhost`, if the app is configured with that host.
