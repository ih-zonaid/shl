# Shellular CLI

Host agent for [Shellular](https://shellular.dev) — connects your dev machine to the Shellular server so you can access your environment remotely from the Shellular app.

## Features

- **Terminal** — full PTY sessions; terminals survive CLI reconnects and are only killed on clean exit
- **Filesystem** — browse, read, write, rename, and delete files within the working directory
- **Ports** — list and kill processes by port
- **Proxy** — HTTP and WebSocket proxying to local services
- **System monitor** — CPU, memory, and battery streaming
- **Agents VIA ACP** — use agents like Codex, Claude Code, OpenCode, Copilot CLI, Pi
- **Android emulator viewer** (LAN mode) — stream and control a connected Android emulator from your phone
- **End-to-end encryption** — all messages are encrypted with libsodium; the pairing key is exchanged out-of-band via QR code

## Requirements

- Node.js 20+
- macOS / Linux / Windows

## Quick Start

```bash
npx shellular
```

Scan the QR code printed in the terminal with the Shellular app to connect.

By default, every unknown client must be approved in the terminal before it can connect.

To run Shellular in the background instead:

```bash
npx shellular start
```

When Shellular is running in daemon mode, unknown clients are not approved interactively. Use `npx shellular clients` to review and approve them.

Stop the background host when you are done:

```bash
npx shellular stop
```

> **Note:** Only one instance of Shellular can run at a time per machine. Starting a second instance will exit immediately.

### Commands

| Command             | Description                                     |
| ------------------- | ----------------------------------------------- |
| `shellular`         | Run Shellular in the foreground                 |
| `shellular start`   | Start the background host and print the QR code |
| `shellular stop`    | Stop the background host                        |
| `shellular restart` | Restart the background host                     |
| `shellular status`  | Show host status, PID, restart count, and logs  |
| `shellular logs`    | Stream background host logs                     |
| `shellular clients` | Review and approve known client devices         |

### Options

| Flag                         | Default                        | Description                                                                              |
| ---------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `--server <url>`             | `https://server.shellular.dev` | Shellular server URL (CLI resolves the nearest relay to connect to)                      |
| `--dir <path>`               | OS home directory (`$HOME`)    | Root directory exposed to the client                                                     |
| `--unknown-clients <policy>` | `requires-approval`            | How unknown clients are handled: `always-reject`, `always-allow`, or `requires-approval` |

`--unknown-clients` only applies to clients that are not already in the local approvals file.

- `requires-approval` is the default. In foreground mode, the CLI asks for approval in the terminal when a new client tries to connect.
- In daemon mode, `requires-approval` records the client as pending and rejects the connection until you approve it with `shellular clients`.
- `always-allow` accepts unknown clients immediately and does not modify the approvals file.
- `always-reject` rejects unknown clients immediately and does not modify the approvals file.

## LAN-only mode

`shellular-local` runs a single HTTPS process that serves the app and the host on your LAN — no relay, no account, nothing leaves your network.

```bash
# Build the app bundle once (the phone loads it from your Mac)
cd app && npx webpack --mode production --env platform=browser --env selfHosted=true

# Run the LAN host
cd packages/cli && pnpm local
```

On your phone (same Wi-Fi): open `https://<your-mac-ip>:8088`, accept the self-signed cert once, set **Settings → Server → Base domain** to `<your-mac-ip>:8088`, then paste the pairing code printed by the CLI.

### Android emulator viewer

With an Android emulator running on the host (e.g. `emulator -avd Pixel_8`), add `--emulator`:

```bash
pnpm local -- --emulator
```

The banner prints an **Emulator** URL. Open `https://<your-mac-ip>:8088/emulator` on your phone (or any browser on the LAN) to get a live, tappable view of the emulator:

- **Tap / drag** on the screen to interact (scrcpy touch injection)
- Toolbar: back, home, power, rotate, keyboard, paste
- WebCodecs H.264 decoding in the browser — no native deps beyond `adb` on the host

This streams the H.264 video over a WebSocket on the same HTTPS origin, so it inherits the self-signed cert you already trusted. Only one scrcpy session runs per host; the stream is shared across viewers.

## Development

```bash
pnpm install
pnpm run dev                          # foreground watch mode
pnpm run dev -- --dir ~/projects      # foreground with custom options
pnpm run dev -- start                 # background host
pnpm run dev -- start --dir ~/projects # background host with custom options
```

### Build

```bash
pnpm run build   # tsc + tsup
```

Output goes to `dist/`. Entry point: `dist/main.js`.

### Format

```bash
pnpm run format
```

## Security

- Filesystem access is restricted to the `--dir` root (path traversal is rejected).
- Files larger than **2 MB** are rejected on read.

## License

AGPL-3.0-only
