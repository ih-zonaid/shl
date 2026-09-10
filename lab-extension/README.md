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
| View images one at a time | **Focus mode**, or <kbd>Alt+Shift+F</kbd>, or the **⛶ Focus** button on a Google Images page |
| Render the whole video | **Render whole video…** (only shown when a video is on screen) |

## Focus mode

A distraction-free viewer over an image grid — `focus.js`. It reads the images
already loaded in the page and shows them one at a time on a black backdrop.

- **Google Images** (`udm=2` / `tbm=isch`) — shows the thumbnail already loaded
  in the page (no network); **Full res** / `o` then fetches the full-size image
  from the source URL in the result's `/imgres` link. Nudges Google's infinite
  scroll when you near the end.
- **Any other page** — every `<img>` currently in the DOM over ~140px.

### Opening it

- **Hover a result** on a Google Images page — a small **⛶ Focus** button
  appears over the top-left of that image. Click it to open just that image in
  the viewer. No mode to turn on; it's always there.
- **<kbd>Alt+Shift+F</kbd> / popup button / bottom-right ⛶ Focus FAB** — toggles
  *armed* focus mode: it opens the viewer at the first tile in view and stays
  armed, so back on the grid (`Esc` / backdrop / `f`) a plain click on any photo
  opens *that* photo instead of Google's preview. The FAB turns green
  (**⛶ Focus: on**). Leave with the ✕ button, `Esc` from the grid, or the toggle.

Either way: if the picked image is part of the loaded grid set, next/prev walk
the rest from there; if it can't be placed in that set, the viewer just shows
that one image (no counter, no arrows) — still with zoom and **Swap face**.

| Key / gesture | Does |
| --- | --- |
| click a photo (while armed, on the grid) | open that photo in the viewer |
| `←` `→` / space, on-screen `‹` `›`, drag sideways | previous / next |
| wheel, `+` / `−`, the foot buttons, double-click | zoom (toward the cursor) |
| drag while zoomed | pan |
| `0` | reset zoom |
| `o` / **Full res** button | fetch the full-size image from its source URL instead of the page thumbnail (falls back to the thumbnail if it won't load); toggles back with **Thumbnail** |
| `s` / **Swap face** button | face-swap the current image in place; the button then toggles swapped ⇄ original |
| `Esc` / `f` / click the backdrop | back to the grid (still armed) |
| ✕ button / `Esc` from the grid | leave focus mode |

**Swap face** sends the URL of *whatever resolution is on screen* — the page
thumbnail by default, or the full-size source if **Full res** is on — to
`reel_server.py` (`POST /swap`, same path the rest of the extension uses) and
shows the returned frame right in the viewer, so you can zoom into the swapped
face. Swapping the thumbnail is the fast path: it's already loaded and gstatic
never blocks the server. The result is cached per image for the life of the
page. Images with only a `data:` source can't be swapped — the server
downloads by URL.

The UI lives in a shadow root, so the host page's CSS can't reach it. Nothing
here touches `reel_server.py` — it only looks at what the page already has.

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
