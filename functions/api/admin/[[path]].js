// SAL Café admin API (Cloudflare Pages Function). All routes require a signed-in administrator,
// except login / setup / session status. Writes require a same-origin request.
import {
  json, err, now, sha256, hashPassword, safeEqual, randomToken, sessionCookie, currentAdmin, sameOrigin,
  validateSnapshot, references, COOKIE, getCookie, ensureDb } from "../../../server/lib.js";

const SESSION_DAYS = 14;
const MAX_IMAGE = 1_500_000, MAX_MUSIC = 15_000_000, CHUNK = 900_000, KEEP_VERSIONS = 30;

export async function onRequest(ctx) {
  await ensureDb(arguments[0].env);
  const { request, env, params } = ctx;
  const path = "/" + (params.path || []).join("/");
  const m = request.method;
  try {
    if (m !== "GET" && m !== "HEAD" && !sameOrigin(request)) return err(403, "Cross-site request blocked");

    // ---------- public auth endpoints ----------
    if (path === "/status" && m === "GET") {
      const admin = await currentAdmin(request, env);
      const hasAdmin = await env.DB.prepare("SELECT 1 FROM admins LIMIT 1").first();
      return json({ admin, needsSetup: !hasAdmin });
    }
    if (path === "/setup" && m === "POST") return setup(request, env);
    if (path === "/login" && m === "POST") return login(request, env);
    if (path === "/logout" && m === "POST") {
      const t = getCookie(request, COOKIE);
      if (t) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(t)).run();
      return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
    }

    // ---------- everything below requires an administrator ----------
    const admin = await currentAdmin(request, env);
    if (!admin) return err(401, "Please sign in");

    if (path === "/draft" && m === "GET") return getDraft(env);
    if (path === "/draft" && m === "PUT") return putDraft(request, env);
    if (path === "/publish" && m === "POST") return publish(request, env, admin);
    if (path === "/versions" && m === "GET") {
      const r = await env.DB.prepare("SELECT id, note, published_at, published_by FROM publications ORDER BY id DESC LIMIT ?").bind(KEEP_VERSIONS).all();
      return json(r.results);
    }
    if (path === "/restore" && m === "POST") {
      const { id } = await request.json();
      const p = await env.DB.prepare("SELECT snapshot FROM publications WHERE id = ?").bind(Number(id)).first();
      if (!p) return err(404, "Version not found");
      await env.DB.prepare("UPDATE drafts SET snapshot = ?, version = version + 1, updated_at = ? WHERE id = 1").bind(p.snapshot, now()).run();
      return getDraft(env);
    }
    if (path === "/images" && m === "POST") return uploadImage(request, env);
    if (path === "/music" && m === "POST") return uploadMusic(request, env);
    if (path === "/admins" && m === "GET") {
      const r = await env.DB.prepare("SELECT id, email, created_at FROM admins ORDER BY id").all();
      return json({ me: admin.id, admins: r.results });
    }
    if (path === "/admins" && m === "POST") return addAdmin(request, env);
    if (path.startsWith("/admins/") && m === "DELETE") {
      const id = Number(path.split("/")[2]);
      if (id === admin.id) return err(400, "You cannot remove your own account");
      await env.DB.batch([
        env.DB.prepare("DELETE FROM sessions WHERE admin_id = ?").bind(id),
        env.DB.prepare("DELETE FROM admins WHERE id = ?").bind(id),
      ]);
      return json({ ok: true });
    }
    if (path === "/password" && m === "POST") {
      const { current, next } = await request.json();
      const row = await env.DB.prepare("SELECT pass_hash, salt, iterations FROM admins WHERE id = ?").bind(admin.id).first();
      const chk = await hashPassword(String(current || ""), row.salt, row.iterations);
      if (!safeEqual(chk.hash, row.pass_hash)) return err(400, "Current password is incorrect");
      if (String(next || "").length < 10) return err(400, "New password must be at least 10 characters");
      const h = await hashPassword(String(next));
      await env.DB.batch([
        env.DB.prepare("UPDATE admins SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?").bind(h.hash, h.salt, h.iterations, admin.id),
        env.DB.prepare("DELETE FROM sessions WHERE admin_id = ? AND token_hash != ?").bind(admin.id, await sha256(getCookie(request, COOKIE))),
      ]);
      return json({ ok: true });
    }
    return err(404, "Not found");
  } catch (e) {
    return err(500, e?.message || "Server error");
  }
}

async function getDraft(env) {
  const [d, p] = await Promise.all([
    env.DB.prepare("SELECT snapshot, version, updated_at FROM drafts WHERE id = 1").first(),
    env.DB.prepare("SELECT id, published_at FROM publications ORDER BY id DESC LIMIT 1").first(),
  ]);
  return json({ snapshot: JSON.parse(d.snapshot), version: d.version, updatedAt: d.updated_at, published: p || null });
}

async function putDraft(request, env) {
  const { snapshot, version } = await request.json();
  const problem = validateSnapshot(snapshot);
  if (problem) return err(400, problem);
  const r = await env.DB.prepare("UPDATE drafts SET snapshot = ?, version = version + 1, updated_at = ? WHERE id = 1 AND version = ?")
    .bind(JSON.stringify(snapshot), now(), Number(version)).run();
  if (!r.meta.changes) return err(409, "The menu was changed in another window. Reload to see the latest version.");
  return json({ ok: true, version: Number(version) + 1, updatedAt: now() });
}

async function publish(request, env, admin) {
  const { note } = await request.json().catch(() => ({}));
  const d = await env.DB.prepare("SELECT snapshot FROM drafts WHERE id = 1").first();
  const problem = validateSnapshot(JSON.parse(d.snapshot));
  if (problem) return err(400, problem);
  await env.DB.prepare("INSERT INTO publications (snapshot, note, published_at, published_by) VALUES (?, ?, ?, ?)")
    .bind(d.snapshot, String(note || "").slice(0, 200) || null, now(), admin.email).run();
  await env.DB.prepare(`DELETE FROM publications WHERE id NOT IN (SELECT id FROM publications ORDER BY id DESC LIMIT ${KEEP_VERSIONS})`).run();
  await cleanupFiles(env);
  const p = await env.DB.prepare("SELECT id, published_at FROM publications ORDER BY id DESC LIMIT 1").first();
  return json({ ok: true, published: p });
}

/** Remove uploaded images / music that no draft or kept version still uses (keeps undo safe). */
async function cleanupFiles(env) {
  const snaps = [(await env.DB.prepare("SELECT snapshot FROM drafts WHERE id = 1").first()).snapshot,
    ...(await env.DB.prepare("SELECT snapshot FROM publications").all()).results.map((r) => r.snapshot)];
  const imgs = new Set(), music = new Set();
  for (const s of snaps) { const r = references(JSON.parse(s)); r.imgs.forEach((x) => imgs.add(x)); r.music.forEach((x) => music.add(x)); }
  const cutoff = now() - 7 * 86400; // keep fresh uploads for a week even if not yet used
  const oldImgs = (await env.DB.prepare("SELECT id FROM images WHERE created_at < ?").bind(cutoff).all()).results;
  const oldMusic = (await env.DB.prepare("SELECT id FROM music_files WHERE created_at < ?").bind(cutoff).all()).results;
  const stmts = [];
  for (const r of oldImgs) if (!imgs.has(r.id)) stmts.push(env.DB.prepare("DELETE FROM images WHERE id = ?").bind(r.id));
  for (const r of oldMusic) if (!music.has(r.id)) stmts.push(
    env.DB.prepare("DELETE FROM music_chunks WHERE file_id = ?").bind(r.id),
    env.DB.prepare("DELETE FROM music_files WHERE id = ?").bind(r.id));
  if (stmts.length) await env.DB.batch(stmts);
}

async function uploadImage(request, env) {
  const type = request.headers.get("content-type") || "";
  if (!/^image\/(webp|jpeg|png)$/.test(type)) return err(400, "Please upload a JPG, PNG or WebP image");
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length || buf.length > MAX_IMAGE) return err(400, "Image is too large (max 1.5 MB after resizing)");
  const hex = (await sha256(randomToken() + Date.now())).slice(0, 32);
  await env.DB.prepare("INSERT INTO images (id, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?)").bind(hex, type, buf.length, buf, now()).run();
  return json({ url: `/img/${hex}` });
}

async function uploadMusic(request, env) {
  const type = (request.headers.get("content-type") || "").split(";")[0];
  if (!/^audio\/(mpeg|mp3|mp4|aac|x-m4a|m4a)$/.test(type)) return err(400, "Please upload an MP3 or M4A audio file");
  const buf = new Uint8Array(await request.arrayBuffer());
  if (!buf.length || buf.length > MAX_MUSIC) return err(400, "Audio file is too large (max 15 MB)");
  const name = decodeURIComponent(request.headers.get("x-file-name") || "music").slice(0, 120);
  const id = (await sha256(randomToken() + Date.now())).slice(0, 32);
  const mime = type === "audio/mp3" ? "audio/mpeg" : type === "audio/x-m4a" || type === "audio/m4a" ? "audio/mp4" : type;
  const n = Math.ceil(buf.length / CHUNK);
  const stmts = [env.DB.prepare("INSERT INTO music_files (id, name, mime, size, chunks, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, name, mime, buf.length, n, now())];
  for (let i = 0; i < n; i++) stmts.push(env.DB.prepare("INSERT INTO music_chunks (file_id, idx, data) VALUES (?, ?, ?)").bind(id, i, buf.subarray(i * CHUNK, (i + 1) * CHUNK)));
  for (let i = 0; i < stmts.length; i += 5) await env.DB.batch(stmts.slice(i, i + 5));
  return json({ id, name, size: buf.length });
}

async function setup(request, env) {
  const { code, email, password } = await request.json();
  if (await env.DB.prepare("SELECT 1 FROM admins LIMIT 1").first()) return err(403, "Setup has already been completed");
  if (await tooManyAttempts(env, request, "setup")) return err(429, "Too many attempts. Try again in 15 minutes.");
  const stored = await env.DB.prepare("SELECT value FROM meta WHERE key = 'setup_code_hash'").first();
  if (!stored || !safeEqual(await sha256(String(code || "").trim().toUpperCase()), stored.value)) {
    await recordFail(env, request, "setup"); return err(400, "Setup code is incorrect");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""))) return err(400, "Enter a valid email");
  if (String(password || "").length < 10) return err(400, "Password must be at least 10 characters");
  const h = await hashPassword(String(password));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO admins (email, pass_hash, salt, iterations, created_at) VALUES (?, ?, ?, ?, ?)").bind(String(email).trim().toLowerCase(), h.hash, h.salt, h.iterations, now()),
    env.DB.prepare("DELETE FROM meta WHERE key = 'setup_code_hash'"),
  ]);
  return login(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify({ email, password }) }), env);
}

async function addAdmin(request, env) {
  const { email, password } = await request.json();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""))) return err(400, "Enter a valid email");
  if (String(password || "").length < 10) return err(400, "Password must be at least 10 characters");
  const h = await hashPassword(String(password));
  try {
    await env.DB.prepare("INSERT INTO admins (email, pass_hash, salt, iterations, created_at) VALUES (?, ?, ?, ?, ?)").bind(String(email).trim().toLowerCase(), h.hash, h.salt, h.iterations, now()).run();
  } catch { return err(400, "An administrator with this email already exists"); }
  return json({ ok: true });
}

const clientKey = (request, scope) => `${scope}:${request.headers.get("cf-connecting-ip") || "local"}`;
async function tooManyAttempts(env, request, scope) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND ts > ?").bind(clientKey(request, scope), now() - 900).first();
  return r.n >= 8;
}
async function recordFail(env, request, scope) {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO login_attempts (key, ts) VALUES (?, ?)").bind(clientKey(request, scope), now()),
    env.DB.prepare("DELETE FROM login_attempts WHERE ts < ?").bind(now() - 86400),
  ]);
}

async function login(request, env) {
  const { email, password } = await request.json();
  if (await tooManyAttempts(env, request, "login")) return err(429, "Too many attempts. Try again in 15 minutes.");
  const row = await env.DB.prepare("SELECT id, email, pass_hash, salt, iterations FROM admins WHERE email = ?").bind(String(email || "").trim().toLowerCase()).first();
  const chk = await hashPassword(String(password || ""), row?.salt || "AAAAAAAAAAAAAAAAAAAAAA==", row?.iterations || 100000);
  if (!row || !safeEqual(chk.hash, row.pass_hash)) { await recordFail(env, request, "login"); return err(401, "Email or password is incorrect"); }
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (token_hash, admin_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), row.id, now() + SESSION_DAYS * 86400, now()),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()),
    env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(clientKey(request, "login")),
  ]);
  return json({ admin: { id: row.id, email: row.email } }, 200, { "set-cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}
