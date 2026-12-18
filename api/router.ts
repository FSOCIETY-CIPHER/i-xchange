import { handle } from "../server/index.js";

/* One Vercel Function serves the whole admin API. vercel.json rewrites
   /api/v1/<path> → /api/router?p=<path>. */
function path(req: Request) {
  const u = new URL(req.url);
  const p = u.searchParams.get("p");
  if (p !== null) return "/" + p.replace(/^\/+/, "");
  return u.pathname.replace(/^\/api\/v1/, "").replace(/^\/api\/router/, "") || "/";
}
const run = (req: Request) => handle(req, path(req));
export const GET = run, POST = run, PUT = run, PATCH = run, DELETE = run;
