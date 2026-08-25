# Lab Face Swap (Chrome extension)

The Android lab browser's face swap, as an MV3 extension. Same approach, same
backend — `reel_server.py` needs **no changes**.

## Install

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
   pick this folder.
2. The settings page opens on first install. Set the server address, hit
   **Test**, then pick a face.

## Settings

`settings.html` — reachable from the popup, the extension's **Options** entry,
or `chrome://extensions`.

- **Swap server** — base URL plus a **Test** button that just GETs `/`, so you
  can tell "wrong address" from "wrong response".
- **Face** — the server's own `/photo` picker in an iframe. It owns the face
  list and the models; a native rebuild would only be somewhere for them to
  drift apart, which is why `LabSheet.java` was a bare WebView too. **Open in a
  tab** is there if the server ever sends `X-Frame-Options`.
- **What gets swapped** — minimum size, one-shot cap, auto batch size, queue
  ceiling, debounce, pre-load margin. These were compiled-in constants in
  `LabScript.java`.
- **Video frames** — longest side and JPEG quality for the one upload path.
- **Start auto mode automatically** — hostnames, one per line; subdomains match.

Saving takes effect in already-open tabs, no reload: the content script watches
`chrome.storage.onChanged`. Everything lives under one storage key, `cfg`, with
defaults in `defaults.js` shared by all three contexts.

## Use

| Action | How |
| --- | --- |
| Swap what's on screen once | popup button, or <kbd>Alt+Shift+S</kbd> |
| Auto swap as you scroll | popup toggle, or <kbd>Alt+Shift+A</kbd> |
| Let the page be swapped again | **Reset page** |
| Render the whole video | **Render whole video…** (only shown when a video is on screen) |

## How it maps to the Android version

| Android | Here |
| --- | --- |
| `LabScript.java` (injected JS strings) | `content.js` |
| `LabSwapClient.java` (HTTP) | `background.js` |
| `LabService.java` (FABs, orchestration) | `popup.js` + `background.js` |
| gear FAB → `/photo` sheet | **Face** section of `settings.html` |
| compiled-in `LabScript` constants | `defaults.js` + the settings page |
| `LabSheet.java` (server UI in a WebView) | a tab on `/open`; `/photo` embedded in the settings page |
| `__labBridge` JS interface | `chrome.runtime.sendMessage` |
| 1.5s keep-alive re-injecting observers | content script re-injected per navigation; it says `hello` and the worker re-arms auto mode |
| `CookieManager.getCookie(url)` | `chrome.cookies.getAll({url})` |
| `Toast` | the popup's status line |

Endpoints used, unchanged: `POST /swap` (URLs in, `id -> data:` out),
`POST /swapdata` (one captured frame), `POST /cookies` (form-encoded, for
yt-dlp), and `GET /open?url=` for the render UI.

## Why the network lives in the service worker

A content-script `fetch` in MV3 is bound by the **page's** CORS policy, so
calling the server from `content.js` would need `Access-Control-Allow-Origin`
on every response. A service-worker `fetch` covered by `host_permissions` is
exempt. So the content script only ever messages the worker.

## If requests fail

- **`Failed to fetch` on an https page** — plain-http requests from the worker
  can be blocked as insecure. `127.0.0.1` and `localhost` are treated as
  trustworthy origins and are not, which is why the default points there. For a
  server on another machine, forward it to loopback rather than using its LAN
  IP directly:
  ```
  ssh -N -L 8090:localhost:8090 you@192.168.0.124
  ```
  and leave the setting on `http://127.0.0.1:8090`.
- **Nothing swaps, no error** — the images are under **Minimum size** (96px by
  default) or already flagged `data-lab-done`. Lower it in settings, or hit
  **Reset page**.
- **`Frame capture failed: tainted`** — the video is a plain cross-origin
  `<video src>`, not MSE, so the canvas is tainted and the frame can't be read.
  Use **Render whole video…** instead.
- **`black`** — DRM (Widevine). Nothing to do about it client-side.

## Notes

- `<all_urls>` host permission is what lets the worker reach both the page's
  images and your server. Narrow `content_scripts.matches` in `manifest.json`
  to the sites you actually use if you'd rather it not run everywhere.
- Cookies for the current site are POSTed to the server in plaintext over HTTP.
  Fine pointed at your own machine; don't point it at anything you don't own.
