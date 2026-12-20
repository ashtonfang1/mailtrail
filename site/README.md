# Worker deploy folder

Mailtrail runs as a single Cloudflare Worker with static assets and one D1 database.

- `worker.mjs` routes API requests, serves the built SPA through `env.ASSETS`, stores cases in D1, and talks to Adaption and Agentboxd with server-side secrets.
- `pipeline.mjs` holds the shared agent pipeline, guardrails, policy gate, and deterministic fallback. It is framework-free so Node tests and the evaluation runner use the same code.
- `samples.mjs` holds the labeled synthetic inbox, playbooks, policies, and tool catalog.

Secrets (set in Freebuff Sites, never in git):

- `ADAPTION_API_KEY`
- `AGENTBOXD_API_KEY` (inbox-scoped Send and read key for `mailtrail@homingbox.net`)

Bindings:

- `DB` (D1). The schema is created and seeded by the Worker on first use.
- `ASSETS` (static assets from `dist/`).

Manifest for Freebuff Sites: `site/manifest.json`.
