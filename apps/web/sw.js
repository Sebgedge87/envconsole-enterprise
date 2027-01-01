// The installable app's service worker. It keeps only the console's own page files (the shell), so the
// app opens in its own window and still starts when the console can't be reached. It never keeps client
// data: requests to /api/ and App Service's /.auth/, other sites and anything but GET aren't touched.
// Page files are network first, so a new build is used straight away. scripts/build-web.mjs stamps the version.
const VERSION = "__SW_VERSION__";
const CACHE = "admin-console-shell-" + VERSION;
const SHELL = ["/", "/index.html", "/app.js", "/app.css", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png"];

/** "network" (left alone) or "shell" (network first, kept copy when offline). Pure. */
function swRoute(url, origin, method) {
  const u = new URL(url);
  if (u.origin !== origin || (method ?? "GET") !== "GET") return "network";
  if (u.pathname.startsWith("/api/") || u.pathname === "/api" || u.pathname.startsWith("/.auth/")) return "network";
  if (SHELL.includes(u.pathname) || u.pathname.startsWith("/icons/") || u.pathname.startsWith("/help/")) return "shell";
  // A page address without a file extension is the shell, which routes on the client.
  if (!/\.[a-z0-9]+$/i.test(u.pathname)) return "shell";
  return "network";
}
self.swRoute = swRoute;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("admin-console-shell-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (swRoute(req.url, self.location.origin, req.method) !== "shell") return;
  const page = req.mode === "navigate" || !/\.[a-z0-9]+$/i.test(new URL(req.url).pathname);
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && res.type === "basic") { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(page ? "/index.html" : req, copy)); }
    return res;
  }).catch(() => caches.match(page ? "/index.html" : req).then((hit) => hit ?? Response.error())));
});
