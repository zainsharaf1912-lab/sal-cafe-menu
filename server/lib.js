// Shared helpers for SAL Café Pages Functions (Cloudflare Workers runtime + D1).
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
export const err = (status, message) => json({ error: message }, status);

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const b64url = (buf) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const now = () => Math.floor(Date.now() / 1000);

export async function sha256(s) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function hashPassword(password, saltB64, iterations = 100000) {
  const salt = saltB64 ? Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0)) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return { hash: b64(bits), salt: b64(salt), iterations };
}
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const COOKIE = "__Host-sal_session";
export function getCookie(request, name) {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${name.replace(/[-_]/g, "\\$&")}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}
export const sessionCookie = (token, maxAge) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

/** Returns the signed-in admin { id, email } or null. */
export async function currentAdmin(request, env) {
  const token = getCookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    "SELECT a.id, a.email FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ? AND s.expires_at > ?",
  ).bind(await sha256(token), now()).first();
  return row || null;
}

/** Blocks cross-site writes: mutating requests must come from this site's own pages. */
export function sameOrigin(request) {
  const origin = request.headers.get("origin");
  return origin === new URL(request.url).origin;
}

// ---------------- Menu snapshot validation ----------------
const str = (v, max, required = true) =>
  v === null || v === undefined || v === "" ? !required : typeof v === "string" && v.trim().length > 0 && v.length <= max;
const num = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const IMG = /^(\/menu\/[A-Za-z0-9._-]{1,80}|\/img\/[a-f0-9]{32})$/;
const UID = (v) => v === undefined || (typeof v === "string" && v.length <= 40) || typeof v === "number";

export function validateSnapshot(s) {
  if (!s || s.format !== "sal-menu/v1" || !Array.isArray(s.categories)) return "Invalid menu format";
  if (s.categories.length > 80) return "Too many categories";
  let items = 0;
  for (const c of s.categories) {
    if (!str(c.name_en, 80) || !str(c.name_ar, 80)) return "Every category needs an English and Arabic name (max 80 characters)";
    if (!Array.isArray(c.items) || !UID(c.uid)) return "Invalid category";
    for (const i of c.items) {
      items++;
      if (!str(i.name_en, 120) || !str(i.name_ar, 120)) return `Every product needs an English and Arabic name (“${i.name_en || i.name_ar || "?"}”)`;
      if (!str(i.description_en, 600, false) || !str(i.description_ar, 600, false)) return "Descriptions are limited to 600 characters";
      if (!num(i.price, 0, 99999) || Math.round(i.price * 100) !== i.price * 100) return `Invalid price for “${i.name_en}”`;
      if (i.image_url !== null && i.image_url !== undefined && !IMG.test(i.image_url)) return `Invalid image for “${i.name_en}”`;
      if (typeof i.available !== "boolean" || !UID(i.uid)) return "Invalid product";
      if (!Array.isArray(i.tags || []) || (i.tags || []).some((t) => !str(t, 40))) return "Invalid tags";
      if (!Array.isArray(i.groups)) return "Invalid options";
      for (const g of i.groups) {
        if (!str(g.name_en, 80) || !str(g.name_ar, 80)) return `Option groups need English and Arabic names (“${i.name_en}”)`;
        if (!num(g.min_select, 0, 50) || !num(g.max_select, 0, 50) || (g.max_select !== 0 && g.max_select < g.min_select)) return `Invalid choice limits in “${g.name_en}”`;
        if (!Array.isArray(g.options) || g.options.length > 100) return "Invalid options";
        for (const o of g.options) {
          if (!str(o.name_en, 80) || !str(o.name_ar, 80)) return `Every option needs an English and Arabic name (“${g.name_en}”)`;
          if (!num(o.price, 0, 99999) || Math.round(o.price * 100) !== o.price * 100) return `Invalid add-on price in “${g.name_en}”`;
          if (typeof o.available !== "boolean") return "Invalid option";
        }
      }
    }
  }
  if (items > 1000) return "Too many products";
  const st = s.settings;
  if (st) {
    for (const k of ["hours_en", "hours_ar", "address_en", "address_ar"]) if (!str(st[k], 200, false)) return "Settings text is limited to 200 characters";
    if (st.instagram && !/^https:\/\/[^\s]{1,200}$/.test(st.instagram)) return "Instagram link must start with https://";
    if (st.music_id && !/^[a-f0-9]{32}$/.test(st.music_id)) return "Invalid music file";
    if (st.music_name && !str(st.music_name, 120, false)) return "Invalid music name";
    if (st.music_enabled !== undefined && typeof st.music_enabled !== "boolean") return "Invalid music setting";
  }
  return null;
}

/** Image / music ids referenced by a snapshot. */
export function references(s) {
  const imgs = new Set(), music = new Set();
  for (const c of s?.categories || []) for (const i of c.items || []) {
    const m = (i.image_url || "").match(/^\/img\/([a-f0-9]{32})$/); if (m) imgs.add(m[1]);
  }
  if (s?.settings?.music_id) music.add(s.settings.music_id);
  return { imgs, music };
}

export async function readBlob(v) {
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return new Uint8Array(v || []); // older D1 returns number[]
}

// ---------------- First-run database setup ----------------
// On the very first request the database creates its tables and loads the real SAL menu (65 products,
// 13 categories, 148 options) as the first draft and published version. Safe to run repeatedly.
import SEED from "./seed.json";
import { SETUP_CODE_HASH } from "./setup-hash.js";
const SCHEMA = ["CREATE TABLE IF NOT EXISTS drafts (id INTEGER PRIMARY KEY CHECK (id = 1), snapshot TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS publications (id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot TEXT NOT NULL, note TEXT, published_at INTEGER NOT NULL, published_by TEXT)", "CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS music_files (id TEXT PRIMARY KEY, name TEXT, mime TEXT NOT NULL, size INTEGER NOT NULL, chunks INTEGER NOT NULL, created_at INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS music_chunks (file_id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file_id, idx))", "CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, iterations INTEGER NOT NULL, created_at INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)", "CREATE TABLE IF NOT EXISTS login_attempts (key TEXT NOT NULL, ts INTEGER NOT NULL)", "CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts (key, ts)", "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"];
let ready = false;
export async function ensureDb(env) {
  if (ready) return;
  if (!env.DB) throw new Error("Database is not connected (missing D1 binding \"DB\")");
  const has = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'drafts'").first();
  if (!has) await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  const t = now(), snap = JSON.stringify(SEED);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO drafts (id, snapshot, version, updated_at) VALUES (1, ?, 1, ?)").bind(snap, t),
    env.DB.prepare("INSERT INTO publications (snapshot, note, published_at, published_by) SELECT ?, 'Initial menu (65 products)', ?, 'setup' WHERE NOT EXISTS (SELECT 1 FROM publications)").bind(snap, t),
    env.DB.prepare("INSERT INTO meta (key, value) SELECT 'setup_code_hash', ? WHERE NOT EXISTS (SELECT 1 FROM admins) AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'setup_code_hash')").bind(SETUP_CODE_HASH),
  ]);
  ready = true;
}
