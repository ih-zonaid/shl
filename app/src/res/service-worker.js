/**
 * Minimal service worker whose only job is to satisfy installability (a valid
 * manifest + a registered, controlling service worker is what lets a browser
 * offer "Add to Home Screen" as a real app icon instead of a plain bookmark).
 *
 * It deliberately does no caching — every request just passes through to the
 * network — since this repo doesn't include the offline-cache implementation
 * a production Shellular deploy may ship separately.
 */

self.addEventListener("install", () => {
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
	event.respondWith(fetch(event.request));
});
