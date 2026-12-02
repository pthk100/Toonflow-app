# AICS integration seam

This fork is used as the creation client of AI Content Studio. Four boundaries are non-negotiable
(see `docs/adr/0001`–`0005` in the platform repo):

1. **Not a source of truth.** Projects, episodes, scenes, shots, takes, jobs and credits live in the
   control-plane Postgres. Canvas JSON is an opaque document in object storage.
2. **No local authentication.** `TOONFLOW_AUTH=disabled`; the client trusts a workspace JWT issued by
   `services/api` and forwards it unchanged.
3. **No provider access.** Model calls go through the platform gateway. No ComfyUI URL, no vendor keys.
4. **Tenancy comes from the token only** — never from a body, query or header.

## Modules

| File | Purpose |
|---|---|
| `workspace-token.ts` | Verify the platform's HS256 workspace JWT; return `{ws, sub, role, exp}` |
| `api-client.ts` | Typed calls to the control plane: project → episode → scene → shot → render |
| `documents.ts` | The one legal key shape for a canvas document, with traversal refused |

## Standalone mode

Unchanged. Without `AICS_API_URL` the desktop app keeps its own storage and auth, as upstream intends.

## SaaS mode

```bash
TOONFLOW_AUTH=disabled
AICS_API_URL=https://api.example.com
AICS_WORKSPACE_TOKEN_SECRET=<shared with services/api>
```

The workspace token is read from the `Authorization: Bearer` header of the incoming request. When it is
missing or expired, the client returns 401 without touching storage.
