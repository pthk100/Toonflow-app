# AICS integration seam

This fork is used as the creation client of AI Content Studio. Four boundaries are non-negotiable
(see `docs/adr/0001`–`0005` in the platform repo):

1. **Not a source of truth.** Projects, episodes, scenes, shots, takes, jobs and credits live in the
   control-plane Postgres. Canvas JSON is an opaque document in object storage.
2. **No local authentication and no signing key.** `TOONFLOW_AUTH=disabled`; the client receives a
   workspace token on the incoming request from `services/api` and **forwards it unchanged**. It never
   mints or verifies a token and never configures a workspace-token secret — the platform's per-cell
   signing secret stays on the server.
3. **No provider access.** Model calls go through the platform gateway. No ComfyUI URL, no vendor keys.
4. **Tenancy comes from the token only** — never from a body, query or header.

## Modules

| File | Purpose |
|---|---|
| `workspace-token.ts` | Read the workspace token off the incoming request and forward it unchanged; decode claims for display only (no local verification) |
| `api-client.ts` | Typed calls to the control plane: project → episode → scene → shot → render |
| `documents.ts` | The one legal key shape for a canvas document, with traversal refused |
| `platform.ts` | `GET /v1/platform` → the shell's title, logo mark and theme CSS variables (`brand.palette`) |
| `canvas-i18n.ts` | The B1 locale order (`?lang` → `aics_lang` cookie → account locale → platform default) and the declared canvas surface key list |

## Standalone mode

Unchanged. Without `AICS_API_URL` the desktop app keeps its own storage and auth, as upstream intends.

## SaaS mode

```bash
TOONFLOW_AUTH=disabled
AICS_API_URL=https://api.example.com
```

No signing secret is configured here. The workspace token is read from the `Authorization: Bearer …`
header of the incoming request and forwarded to the control plane as-is; when it is missing or
malformed the client returns 401 without touching storage, and an expired or forged token is refused
by the control plane (401) — never re-minted locally.
