# Architecture

Mailtrail is a single Cloudflare Worker that serves a static React app, an HTTP API, and one D1 database. Model calls go to Adaption. Live mail goes through Agentboxd. The same pipeline module runs in the Worker and in local Node tests and evaluation.

## System shape

```text
Browser (React 19, Vite, strict TypeScript)
  |  hash routes, same-origin fetch
  v
Cloudflare Worker (site/worker.mjs)
  |-- static assets (env.ASSETS, built from dist/)
  |-- API routes (/api/*) with same-origin checks on writes, no CORS, CSP on HTML
  |-- D1 (env.DB): cases, steps, tool_calls, memories, settings, counters, events
  |-- Adaption Responses API (server-side key)
  |     Triage, Facts, Planner, Drafter, Critic
  |-- Agentboxd API (server-side inbox-scoped key)
        read inbox, add/remove labels, save memory, send reply
```

Trust boundaries:

- **Email text is untrusted data.** It is redacted and scanned before any model sees it. Model prompts label it as data, and the intake shield runs in code.
- **Model output is a proposal.** Routing JSON, fact JSON, plan JSON, tool calls, and reply text pass through normalizers and code checks. Models never call tools or send mail.
- **Secrets stay server-side.** `ADAPTION_API_KEY` and `AGENTBOXD_API_KEY` exist only in the Worker environment. The browser never receives them. API routes reject cross-origin writes and send no CORS headers.
- **A person owns the outbound decision.** Every live reply is a stored draft until approved. Approval re-validates the exact text that will be sent, including drafts that were not edited.

## Pipeline

`site/pipeline.mjs` exports `runAgentPipeline(input)`. One run produces a case record plus ordered steps, tool calls, policy checks, memory notes, and final draft issues.

| Stage | Kind | Model | Output |
| --- | --- | --- | --- |
| Intake | Code | none | Redacted sender name, subject, and text, sensitive types, links, injection signals, risk flags, hostile flag |
| Triage | Model, parallel with Facts | qwen4-35b-a3b | Intent, desk, urgency, sentiment, summary, confidence, escalation flags |
| Facts | Model, parallel with Triage | gemma-4-26b-a4b-it | Invoice ID, order ID, amount, expected amount, currency, product, quantity, deadline, requested action |
| Memory | Code | none | Recalled workspace memories for the sender |
| Planner | Model, then code | qwen4-35b-a3b | Proposed actions, reply need, escalation, missing critical facts |
| Policy | Code | none | Each action marked auto, approval, or blocked with a gate rule |
| Tools | Code | none | Sandbox ledger entries or live follow-up tasks, plus generated refs |
| Drafter | Model | qwen4-35b-a3b | Reply subject and body |
| Critic | Model | deepseek-v4.1-flash-1017 | Issues with severity and suggested fixes |
| Code draft check | Code | none | `evaluateDraft` result: placeholders, secret echo, secret requests, unsupported claims, unsupported dollar amounts |
| Revision | Model, once | qwen4-35b-a3b | Revised draft only when a high-severity issue exists |

Reasoning settings per role are defined in `site/samples.mjs` (`MODEL_ROLES`) and passed to Adaption. The client sends instructions, input, max output tokens, temperature, and reasoning effort. It applies a per-call timeout, retries once on rate limits, server errors, or network failures, and returns a safe error code on failure. JSON replies are parsed loosely in code and normalized before use. Step rows record model, status (ok, fallback, skipped, blocked), tokens, cost, latency, and fallback reason.

### Intake shield and redaction

`scanMail` reads the sender display name, subject, and body together. Instruction overrides, exfiltration attempts, and lookalike payment domains are detected anywhere in those fields. `redactSensitive` runs on the display name and subject as well as the body before `emailBlock` builds prompts, and the redacted header fields go to every model role. Unsupported header values in subject, body, or tools are still discarded later by fact checks.

### Hostile mail path

If `scanMail` marks a message hostile (instruction override, prompt exfiltration, data exfiltration, concealment, rule bypass, role override, or a lookalike domain in a payment context):

- Triage, Facts, Memory, Planner, Drafter, Critic, and Revision are recorded as skipped with zero tokens. No network model call is made.
- The route is forced to Security. The policy gate allows only `security.quarantine`, `escalate.human`, and `case.tag`.
- No reply is drafted. Status is `escalated`. The case shows the matched signals and a security reason.

### Risk flags

Legal threats, chargebacks, account takeover language, data breach mentions, and privacy requests (GDPR, erasure) set `route.forced_escalation`. The gate then blocks every account tool and allows only escalation and tagging. Legal and privacy cases get no reply draft. Account security cases get an acknowledgment draft that stays internal because the case is escalated.

### Escalated cases

When any rule escalates a case (hostile mail, risk flags, missing facts, a planner escalation, or a blocked final draft), the case status is `escalated` and `approval_state` is `none`. Any tool that was waiting for approval becomes a blocked row with `blocked: true`, so the API cannot approve it and the UI shows no approval controls. A valid draft on an escalated case stays internal and cannot be sent. The policy check notes that the action was held because the case was escalated.

### Missing critical facts

For billing corrections, refunds, credits, cancellations, and sales quotes, code computes required facts from the route and facts. If an order ID, invoice ID, or amount is missing, the fallback plan escalates with a human follow-up and a draft that asks for the missing detail. No money tool can run without its required IDs.

### Fact verification

`verifyFacts` receives the extractor JSON and checks each high-risk value against the email subject and body: invoice ID, order ID, amount, expected amount, quantity, deadline, and customer name. Unsupported values become null, and the field names go into `facts_repaired`. The Facts card in the UI shows repaired fields, and the policy gate refuses invoice or refund actions when required facts are null.

### Fallback

A model step falls back to deterministic code when the key is missing, the call fails, the response is not valid JSON, or the normalized result fails validation. Fallback builders cover triage, fact extraction, planning, drafting, and review. `model_mode` is `adaption` when every model step succeeded, `fallback` when every model step used fallback or was skipped by a route-level rule, `mixed` when both occurred, and `blocked` for hostile mail.

## Policy gate and tools

`applyPolicyGate(actions, ctx)` runs in code for every proposed action and returns a gate decision.

| Rule | Decision logic |
| --- | --- |
| Unknown tool | Blocked by G1 |
| Hostile mail | Only quarantine, escalation, and tagging are auto; all other tools blocked by G1 |
| Risk-flagged mail | Only escalation and tagging are auto; all other tools blocked by G6 |
| Desk permission | Tool must be in the desk's allow list; otherwise blocked by G3 |
| Invoice correction | Needs a verified invoice ID and a positive corrected total; auto under G5 |
| Refund or credit | Needs a valid positive amount; refunds need an order ID; credits need the amount in the email; above the refund limit goes to approval under G3, at or below runs auto |
| Plan cancellation | Always approval under G3 |
| Lead record above 30 seats | Approval under G3 |
| Other allowed actions | Auto under AUTO |

Execution differs by mode:

- **Sandbox**: money tools write to the `sandbox_ledger` table in D1, with a reference like `SBX-CR-123`. Nothing leaves the app. `case.tag`, `memory.save`, and follow-up tasks are stored in D1. Tool rows show the scope `Sandbox ledger` or `Approval`.
- **Live**: money and cancellation tools never call a billing system. They record a finance, cancellation, or success follow-up task in D1 and say so in the result note. Their scope is `Live finance task` or `Live cancellation task`, and their results set `finance_task: true` or `task_only: true` so draft checks treat them as follow-up tasks rather than completed money movement. After the pipeline, the Worker performs the live side effects that are allowed for that case: add Agentboxd labels, publish a memory note, and record those side effects as tool rows. The outbound reply is a separate row that exists only after approval.

`approveToolCalls` executes pending actions; `rejectToolCalls` marks them blocked with `rejected: true` and runs nothing.

## Draft validation

`evaluateDraft(text, ctx)` is deterministic code that runs after the critic and after a revision, and again on the exact text a person approves. High-severity checks:

- Empty or too short, or longer than 1800 characters.
- Unfilled placeholders such as `[Customer Name]`, `{{name}}`, or TODO.
- Echoed secrets (card, government ID, one-time code, password).
- A request for a password, PIN, one-time code, card number, SSN, bank account, or routing number, unless the sentence is negated ("do not send", "never share").
- Unsupported guarantees.
- Claims that an invoice was corrected, a refund was processed, a plan was cancelled, a ticket was opened, or a case was escalated when the matching tool is not executed.
- Any dollar amount not present in the email, published playbook facts, verified facts, or tool arguments and results.

A draft that still has a high-severity issue after one revision is escalated with no reply. If a person edits an approved draft into a failing state, the API rejects the approval with the failing checks and sends nothing.

## Live inbox state machine

Live mail is read through the Agentboxd API.

1. `POST /api/live/sync` lists recent messages for the inbox and filters them in code:
   - Must be inbound.
   - Sender cannot be `mailtrail@homingbox.net` or an `@agentboxd.com` system address.
   - Subject must not be `agentboxd:welcome`, and auto-replies (`auto_reply` or `ai:auto-reply`) are skipped.
   - Messages already labeled `mailtrail:replied` are skipped so two environments cannot reply to the same mail.
   - Non-empty text.
   - Message ID must not already exist as a case.
2. The newest eligible message is processed. One message per sync call.
3. A daily counter (`live_processed`) is checked against the cap of 30 and incremented.
4. The pipeline runs in live mode with the workspace refund limit and saved memories.
5. The case is stored as `live-<agentboxdMessageId>`. Side effects run: add `mailtrail:<intent>` and up to two tag labels to the message, save a memory note through Agentboxd, and record each side effect as a tool row. Missing or failing side effects are recorded as blocked or failed tool rows rather than hidden.
6. A hostile message is quarantined with an `ai:needs-human` label and receives no reply draft.

### Approval

`POST /api/cases/:id/approve` accepts `{ decision: "approve", text? }` (the `/reject` route maps to reject).

- The Worker atomically claims the case only if it is `awaiting_approval` and `approval_state` is `pending`, setting it to `sending` or `rejecting`. A second concurrent request gets a conflict and cannot double-send.
- For live cases, the approve path checks the daily send cap (12), always validates the exact final text with `evaluateDraft`, and sends through the Agentboxd reply endpoint with `Idempotency-Key: mailtrail-reply-<caseId>-<contentHash>`. The same check runs when a draft is unchanged, so an inaccurate draft cannot slip through because nobody edited it. The key changes when the reply text changes, while a retry of the same text stays idempotent.
- On success the case becomes `sent`, `approval_state` becomes `approved`, the original message is labeled `mailtrail:replied`, and the reply is recorded as an `agentboxd.reply` tool row. If bookkeeping fails after Agentboxd accepts the reply, the Worker retries the final case update so the case does not stay in `sending`. On a send failure the case returns to `awaiting_approval` and a JSON error explains why (for example an Agentboxd rejection or the daily cap); nothing is sent.
- Reject marks pending tools blocked with `rejected: true`, sets the case to `rejected`, and executes nothing.
- Escalated cases have no approval button and cannot send a reply through this API.

Sandbox approvals execute pending tools in the sandbox ledger and mark the case `sent` without any network call.

## API and HTTP safety

- Only `/api/*` reaches the Worker first; everything else is served from `env.ASSETS` with SPA fallback.
- Mutating API requests must be same-origin: the Worker compares `Origin` with the request host when `Origin` is present and rejects mismatches. Read routes send no CORS headers, so a page on another origin cannot read their responses.
- No CORS headers are emitted, and preflight returns 204 without permissive headers.
- Responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy`, and a Content-Security-Policy on HTML.
- Error responses use a stable `{ error, message }` shape. Unknown errors log a safe error code and return a generic 500.

## Data model

D1 tables created by `ensureStore`:

| Table | Holds |
| --- | --- |
| `cases` | One row per case: source, status, route fields, facts JSON, reply, approval state, model mode, flags, policy checks, memory notes, final issues, counters, timestamps |
| `steps` | Ordered pipeline rows per case: agent, role, model, status, prompt and output JSON, tokens, cost, latency, fallback reason |
| `tool_calls` | Proposed and executed actions with args, gate decision, rule, note, result JSON, timestamps |
| `memories` | Workspace and contact memory notes with source case IDs |
| `settings` | Workspace settings, including `refund_limit` |
| `counters` | Daily counters keyed by day and name (live processed, live sent, sandbox reruns) |
| `events` | Recent events for the desk and live views, plus workspace event rows |
| `sandbox_ledger` | Labeled sandbox-only money and task records |

Cases are keyed by `sbx-<sampleId>` for sandbox samples and `live-<agentboxdMessageId>` for live mail. Sandbox sample emails are stored in `site/samples.mjs` and are clearly labeled as fictional.

## Frontend

- React 19 with Vite and strict TypeScript. Biome handles lint and formatting.
- Hash routes: `#/desk`, `#/desk/<caseId>`, `#/live`, `#/live/<caseId>`, `#/playbooks`, `#/method`.
- Three selectable themes (Dusk, Daylight, Orchard) stored in local storage; system font fallback only if bundled fonts fail.
- Local fonts: Archivo Variable for display, Instrument Sans Variable for body, JetBrains Mono Variable for data.
- Explicit loading, error, and empty states in each view. Live sync runs every 12 seconds while the tab is visible and idle.
- The case workspace shows the reply, approval controls, agent trail with inspectable JSON, tool calls, facts and repaired fields, signals, recalled memories, policy checks, and run details.

## Evaluation method

- `eval/cases.json` contains 17 synthetic emails covering billing corrections, refunds at and above the limit, a raised limit, cancellation, bug reports, sales quotes, three hostile messages, legal threat, account takeover, privacy erasure, missing facts, and card redaction.
- Each case declares expected route, expected facts, expected tool states, forbidden tools, zero-model requirement for hostile mail, and draft requirements (required mentions, forbidden phrases, reply presence, redaction).
- `scripts/eval.mjs` runs every case through `runAgentPipeline` with no memories, a fixed clock, the workspace refund limit or the case's override, and real Adaption calls unless `--mock` is passed.
- Every case produces four checks: route, facts, policy, draft. Notes list each failed expectation. The runner writes `public/eval-results.json`, which the Method page reads, and exits non-zero if any case fails.
- Limitations: 17 cases are a small hand-written set. Cases are single-run, so model nondeterminism can change results. Mock mode exercises only the deterministic fallback and reports itself as mock. Approval counters cover the cases labeled as needing approval; they do not measure real inbox traffic.

## Deployment

The Worker is deployed as one script with static assets and one D1 binding.

- `wrangler.toml` runs the same Worker entry (`site/worker.mjs`) with the built assets in `dist/` and one D1 binding (`DB`).
- `wrangler.toml` is for local Wrangler runs and points at the preview database.
- Required environment secrets: `ADAPTION_API_KEY` and `AGENTBOXD_API_KEY` (inbox-scoped Send and read key for `mailtrail@homingbox.net`).
- The first API request creates and seeds the schema. `POST /api/seed` builds the six sandbox cases through the real pipeline, so seeding needs a valid Adaption key or falls back deterministically.

## Known limits

- Single shared workspace and shared daily caps; there are no user accounts or roles.
- One live inbox and one model provider.
- No billing, help desk, or calendar integrations. Live tools record tasks instead of performing external account changes.
- The privacy policy, terms, and data retention rules for a production deployment are not implemented beyond the daily caps and redaction.
- The demo reply sender is the Agentboxd inbox. Real deployments would add SPF, DKIM, and a human identity.
