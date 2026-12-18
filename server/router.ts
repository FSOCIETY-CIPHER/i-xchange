import { Ctx, json, errorResponse, clientIp } from "./http.js";
import { HttpError } from "./db.js";
import { loadSession } from "./auth.js";

export type Handler = (ctx: Ctx) => Promise<unknown>;
type Route = { method: string; parts: string[]; handler: Handler; open: boolean };
const routes: Route[] = [];

/** Register a route. `open` marks routes that don't need a signed-in admin (public, auth, webhooks, cron). */
export function route(method: string, path: string, handler: Handler, open = false) {
  routes.push({ method, parts: path.split("/").filter(Boolean), handler, open });
}

function match(method: string, path: string) {
  const segs = path.split("/").filter(Boolean);
  for (const r of routes) {
    if (r.method !== method || r.parts.length !== segs.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (r.parts[i].startsWith(":")) params[r.parts[i].slice(1)] = decodeURIComponent(segs[i]);
      else if (r.parts[i] !== segs[i]) { ok = false; break; }
    }
    if (ok) return { r, params };
  }
  return null;
}

/** Entry point shared by the Vercel function and the local dev server. `path` is after /api/v1. */
export async function handle(req: Request, path: string): Promise<Response> {
  const ctx: Ctx = { req, url: new URL(req.url), params: {}, ip: clientIp(req), setCookie: [] };
  try {
    path = path.split("?")[0];
    const m = match(req.method, path);
    if (!m) throw new HttpError(404, "not_found");
    ctx.params = m.params;
    // CSRF: browsers can't add custom headers cross-site without a CORS preflight we never allow.
    // Only server-to-server webhooks (marked open + non-GET) are exempt.
    if (req.method !== "GET" && !(m.r.open && m.r.parts[0] === "telegram") && req.headers.get("x-ix") !== "1") throw new HttpError(403, "csrf", "Missing request header.");
    await loadSession(ctx);
    const out = await m.r.handler(ctx);
    const res = out instanceof Response ? out : json(out ?? { ok: true });
    for (const c of ctx.setCookie) res.headers.append("set-cookie", c);
    return res;
  } catch (e) {
    const res = errorResponse(e);
    for (const c of ctx.setCookie) res.headers.append("set-cookie", c);
    return res;
  }
}
