// Public menu data: the latest published snapshot. ?preview=1 returns the draft, for signed-in admins only.
import { json, err, currentAdmin, ensureDb } from "../../server/lib.js";

export async function onRequestGet({ request, env }) {
  await ensureDb(arguments[0].env);
  const url = new URL(request.url);
  if (url.searchParams.get("preview") === "1") {
    if (!(await currentAdmin(request, env))) return err(401, "Preview is only available to signed-in administrators");
    const d = await env.DB.prepare("SELECT snapshot, updated_at FROM drafts WHERE id = 1").first();
    return new Response(`{"preview":true,"published_at":${d.updated_at},"snapshot":${d.snapshot}}`,
      { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }
  const p = await env.DB.prepare("SELECT id, snapshot, published_at FROM publications ORDER BY id DESC LIMIT 1").first();
  if (!p) return err(404, "No menu published yet");
  const etag = `"v${p.id}"`;
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
  return new Response(`{"preview":false,"published_at":${p.published_at},"snapshot":${p.snapshot}}`, {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate", etag },
  });
}
