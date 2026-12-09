// Serves product photos uploaded from the admin dashboard (stored in D1).
import { readBlob, ensureDb } from "../../server/lib.js";
export async function onRequestGet({ params, env }) {
  await ensureDb(arguments[0].env);
  if (!/^[a-f0-9]{32}$/.test(params.id)) return new Response("Not found", { status: 404 });
  const r = await env.DB.prepare("SELECT mime, data FROM images WHERE id = ?").bind(params.id).first();
  if (!r) return new Response("Not found", { status: 404 });
  return new Response(await readBlob(r.data), { headers: { "content-type": r.mime, "cache-control": "public, max-age=31536000, immutable" } });
}
