# SAL Café menu: Cloudflare Pages build

This branch is deployed by Cloudflare Pages (Git integration).
- `out/`: the pre-built website (customer menu `/`, `/ar/`, admin `/admin/`)
- `functions/` + `server/`: the API (menu data, admin, photos, music), backed by a D1 database bound as `DB`.

Cloudflare settings: **Build command:** *(empty)* · **Build output directory:** `out` · **Production branch:** `cloudflare`.
On first request the database creates its tables and loads the original menu automatically.
Source code and tests live in the full project ZIP.
