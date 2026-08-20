import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".cjs": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".ico": "image/vnd.microsoft.icon",
	".webp": "image/webp",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".eot": "application/vnd.ms-fontobject",
	".map": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
};

/** `manifest.json` needs its own registered media type for the browser to treat it as a Web App Manifest. */
function contentTypeFor(filePath: string): string {
	if (path.basename(filePath) === "manifest.json") {
		return "application/manifest+json; charset=utf-8";
	}
	return MIME_TYPES[path.extname(filePath)] ?? "application/octet-stream";
}

/**
 * Serves the app's production build (a plain static bundle, no server-side
 * routing) so `shellular-local` alone is "the server" — no separate webpack
 * dev server needs to keep running. There's no client-side router (confirmed:
 * no react-router in the app), so every path either names a real built file
 * or falls back to `index.html`.
 */
export function serveStatic(
	rootDir: string,
	req: http.IncomingMessage,
	res: http.ServerResponse,
): void {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ success: false, error: "Not found" }));
		return;
	}

	const pathname = decodeURIComponent(
		new URL(req.url ?? "/", "http://localhost").pathname,
	);
	const wantsIndex = pathname === "/" || !path.extname(pathname);
	const relative = wantsIndex ? "index.html" : pathname.replace(/^\/+/, "");
	const resolved = path.resolve(rootDir, relative);

	// Path-traversal guard: resolved must stay inside rootDir.
	if (!resolved.startsWith(path.resolve(rootDir) + path.sep) && resolved !== path.resolve(rootDir)) {
		res.writeHead(403, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ success: false, error: "Forbidden" }));
		return;
	}

	fs.readFile(resolved, (err, data) => {
		if (err) {
			res.writeHead(404, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ success: false, error: "Not found" }));
			return;
		}

		res.writeHead(200, {
			"Content-Type": contentTypeFor(resolved),
			"Content-Length": data.length,
			// The bundle only changes when you rebuild; always revalidating avoids
			// a stale-cached app confusing testing after a rebuild.
			"Cache-Control": "no-cache",
		});
		res.end(req.method === "HEAD" ? undefined : data);
	});
}
