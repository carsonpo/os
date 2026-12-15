// Serves a Mote build that has no back end (apps/www) from the working directory: its files as
// they are, `/` as index.html, anything else 404. Run by ops/os-www.service:
//   bun /srv/os/static.js --port 4904
import { join, normalize } from "node:path";

const port = Number(process.argv[process.argv.indexOf("--port") + 1] || 4904);
const root = process.cwd();
const types = { html: "text/html; charset=utf-8", js: "text/javascript", json: "application/json", webmanifest: "application/manifest+json", png: "image/png", svg: "image/svg+xml", txt: "text/plain; charset=utf-8", wasm: "application/wasm", css: "text/css" };

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const rel = normalize(path == "/" ? "/index.html" : path);
    if (rel.includes("..") || rel.startsWith("/server") || rel == "/build.txt" || rel == "/Dockerfile") return new Response("Not found", { status: 404 });
    const file = Bun.file(join(root, rel));
    if (!(await file.exists())) return new Response("Not found", { status: 404 });
    const ext = rel.split(".").pop();
    return new Response(file, { headers: { "content-type": types[ext] ?? "application/octet-stream", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": ext == "html" || rel == "/sw.js" ? "no-cache" : "public, max-age=3600" } });
  },
});
console.log(`serving ${root} on 127.0.0.1:${port}`);
