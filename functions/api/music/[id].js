// Streams the café music file (stored in D1 as chunks) with HTTP Range support, required by iPhone/iPad Safari.
import { readBlob, ensureDb } from "../../../server/lib.js";
export async function onRequestGet({ request, params, env }) {
  await ensureDb(arguments[0].env);
  if (!/^[a-f0-9]{32}$/.test(params.id)) return new Response("Not found", { status: 404 });
  const f = await env.DB.prepare("SELECT mime, size, chunks FROM music_files WHERE id = ?").bind(params.id).first();
  if (!f) return new Response("Not found", { status: 404 });
  const CH = 900_000, size = f.size;
  let start = 0, end = size - 1, status = 200;
  const range = request.headers.get("range");
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      if (m[1] === "" && m[2]) { start = Math.max(0, size - Number(m[2])); }
      else { start = Number(m[1]); if (m[2]) end = Math.min(size - 1, Number(m[2])); }
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      status = 206;
    }
  }
  const first = Math.floor(start / CH), last = Math.floor(end / CH);
  const rows = (await env.DB.prepare("SELECT idx, data FROM music_chunks WHERE file_id = ? AND idx BETWEEN ? AND ? ORDER BY idx").bind(params.id, first, last).all()).results;
  const out = new Uint8Array(end - start + 1); let off = 0;
  for (const r of rows) {
    const d = await readBlob(r.data), base = r.idx * CH;
    const s = Math.max(start, base) - base, e = Math.min(end + 1, base + d.length) - base;
    out.set(d.subarray(s, e), off); off += e - s;
  }
  const headers = { "content-type": f.mime, "accept-ranges": "bytes", "content-length": String(out.length), "cache-control": "public, max-age=31536000, immutable" };
  if (status === 206) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  return new Response(out, { status, headers });
}
