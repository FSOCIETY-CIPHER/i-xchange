/* Local dev: serves web/ (clean URLs like Vercel) and the API on one port. */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { handle } from "../server/index.js";

process.env.DATABASE_URL ||= "postgres:///ixchange_dev?host=/tmp";
process.env.SETUP_TOKEN ||= "local-setup";
const PORT = Number(process.env.PORT || 5174), ROOT = join(process.cwd(), "web");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon" };

createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/v1/")) {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const r = await handle(new Request(url, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method!) ? undefined : Buffer.concat(chunks) }), url.pathname.slice(7));
      const out: Record<string, string | string[]> = {}; r.headers.forEach((v, k) => { if (k !== "set-cookie") out[k] = v; });
      const sc = r.headers.getSetCookie(); if (sc.length) out["set-cookie"] = sc;
      res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(ROOT, p);
    if (!file.startsWith(ROOT)) throw 0;
    const s = await stat(file).catch(() => null);
    if (s?.isDirectory()) file = join(file, "index.html");
    else if (!s) file += ".html";
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(buf);
  } catch { res.writeHead(404).end("Not found"); }
}).listen(PORT, "127.0.0.1", () => console.log(`iXchange dev → http://127.0.0.1:${PORT}  (admin: /admin, setup token: ${process.env.SETUP_TOKEN})`));
