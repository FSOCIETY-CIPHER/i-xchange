import { z } from "zod";
import { HttpError } from "./db.js";

export type Ctx = {
  req: Request;
  url: URL;
  params: Record<string, string>;
  ip: string;
  admin?: AdminCtx;
  setCookie: string[];
};
export type AdminCtx = { id: string; email: string; name: string; roles: string[]; sessionId: string; perms: Set<string> };

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function errorResponse(e: unknown) {
  if (e instanceof HttpError) return json({ error: e.code, message: e.message, details: e.details }, e.status);
  if (e instanceof z.ZodError) return json({ error: "invalid_input", message: "Check the fields and try again.", details: e.flatten() }, 422);
  const code = (e as any)?.code;
  if (code === "22P02") return json({ error: "not_found", message: "Not found." }, 404); // malformed uuid in a path
  if (code === "23505") return json({ error: "conflict", message: "That already exists." }, 409);
  console.error(e);
  return json({ error: "server_error", message: "Something went wrong on our side." }, 500);
}

export async function body<T extends z.ZodTypeAny>(ctx: Ctx, schema: T): Promise<z.infer<T>> {
  let raw: unknown = {};
  const text = await ctx.req.text();
  if (text) {
    if (text.length > 100_000) throw new HttpError(413, "too_large");
    try { raw = JSON.parse(text); } catch { throw new HttpError(400, "bad_json"); }
  }
  return schema.parse(raw);
}

export function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  (req.headers.get("cookie") || "").split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

export function clientIp(req: Request) {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}

export const isProd = () => process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production";
