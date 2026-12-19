// Local server for the chat: the static site plus api/chat.js, the way Vercel runs it.
//   node tests/chat.server.mjs 8124          (needs ANTHROPIC_API_KEY for real answers)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
process.chdir(root);
const chat = createRequire(import.meta.url)("../api/chat.js");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".geojson": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/chat") {
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    let body = "";
    for await (const c of req) body += c;
    try { req.body = body ? JSON.parse(body) : undefined; } catch { req.body = undefined; }
    return chat(req, res);
  }
  const file = path.join(root, decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.statusCode = 404;
    return res.end();
  }
  const size = fs.statSync(file).size, m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
  res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
  if (!m) return fs.createReadStream(file).pipe(res);
  const a = Number(m[1]), b = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1);
  res.writeHead(206, { "Content-Range": `bytes ${a}-${b}/${size}`, "Content-Length": b - a + 1 });
  fs.createReadStream(file, { start: a, end: b }).pipe(res);
});

if (process.argv[1] === import.meta.filename) {
  server.listen(Number(process.argv[2] || 8124), "127.0.0.1", () => console.log("ready"));
}
