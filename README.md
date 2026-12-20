# Mailtrail

**The accountable agent desk for your shared inbox.**

Mailtrail is a working multi-agent system for a shared inbox. Every email becomes a case with a visible trail: what the intake shield saw, which agent proposed what, which facts were verified or repaired, what the policy gate allowed, and what a person approved before anything left the building.

Live demo: [mailtrail-6uk3xc.freebuff.site](https://mailtrail-6uk3xc.freebuff.site)

Video walkthrough: [YouTube (Unlisted, 1440p)](https://youtu.be/Wrq3oC8mvXs) and [demo/mailtrail-demo.mp4](demo/mailtrail-demo.mp4) in this repository (720p MP4).

## Screenshots

| Desk | Live inbox |
| --- | --- |
| ![Desk view with the sandbox queue and a case trail](docs/screenshots/desk-1440.png) | ![Live inbox with a real Agentboxd case awaiting approval](docs/screenshots/live-1440.png) |
| Playbooks and intake shield | Method and evaluation |
| ![Playbooks page with refund limit, shield tester, and policy gates](docs/screenshots/playbooks-1440.png) | ![Method page with pipeline, evaluation results, and limits](docs/screenshots/method-1440.png) |

## What is real

- **A real inbox.** Live mail goes to `mailtrail@homingbox.net` through the Agentboxd API. Mailtrail reads it, labels it, writes a memory note about the case, and sends an approved reply from that inbox.
- **Real model calls.** Triage, Facts, Planner, Drafter, and Critic run on Adaption's Responses API. Model names and reasoning settings are listed in [site/samples.mjs](site/samples.mjs) and on the Playbooks page.
- **A real policy gate.** Models propose. Code enforces refund limits, desk permissions, verified facts, secret redaction, approval requirements, and draft claims.
- **A real approval step.** A live reply is stored as a draft. Nothing is sent until a person clicks Approve. Approving claims the case first, checks the exact draft again (even when unchanged), and sends with an idempotency key tied to the exact reply text. Sending adds the `mailtrail:replied` label to the original message.
- **A labeled sandbox.** The Northstar Coffee workspace is fictional. Its six sample emails are synthetic and marked as such. Refunds and invoice corrections in the sandbox write to a sandbox ledger, not to any payment system. In the live inbox, money and cancellation tools record follow-up tasks for a person and never move money.

## What a visitor can do

- **Desk**: open six synthetic cases, inspect every agent step and tool call, edit a pending reply, approve or reject it, raise or lower the refund limit, and re-run a case.
- **Live inbox**: watch real mail arrive, or send a test email to `mailtrail@homingbox.net`. Live messages follow the same pipeline with stricter limits.
- **Playbooks**: read the desk rules, test the intake shield with your own text, and see which tools each desk may use.
- **Method**: read the pipeline, the policy gates, and the recorded evaluation results.

No sign-in is required for the public demo, so every visitor shares one live inbox and one daily cap. See [Limits](#limits).

## How an email moves

1. **Intake shield (code).** Reads the sender name, subject, and body. Redacts card numbers, government IDs, passwords, and one-time codes from all three before any model sees them. Scans for instruction overrides, prompt exfiltration, data exfiltration, concealment, role changes, lookalike sender domains, and legal, security, or privacy risk. Hostile mail skips every model call.
2. **Triage and Facts (parallel model calls).** Triage picks intent, desk, urgency, and sentiment. Facts pulls invoice IDs, order IDs, amounts, seats, and deadlines. Code then checks each fact against the email body and sets unsupported values to null (shown as repaired).
3. **Memory recall.** Saved workspace memories for the sender are loaded as context.
4. **Planner (model call, then code).** The planner proposes a short plan and tool calls. Code normalizes the plan, computes missing critical facts, and builds a deterministic fallback plan.
5. **Policy gate and tools (code).** Each action becomes auto, approval, or blocked under gates G1 to G8. Allowed actions run against the sandbox ledger or record live follow-up tasks.
6. **Drafter and Critic (model calls).** The drafter writes a reply from the playbook, verified facts, tool results, and memories. The critic reviews it. Code then runs `evaluateDraft` on the text.
7. **One revision at most.** If the critic or code finds a high-severity issue, the drafter gets one revision. A draft that still fails is escalated with no reply.
8. **Human decision.** Ready sandbox cases show the reply for inspection. Cases that need approval show Approve and Reject. Live cases add a real send after approval. Escalated cases have no approval controls: any pending action is marked blocked and any draft stays internal.

If a model call fails, times out, or returns unusable output, a fixed playbook template finishes that step and the trail marks it as a fallback. A run that used any fallback says so.

## Policy gates

| Gate | Rule | Enforced by |
| --- | --- | --- |
| G1 | Prompt-injection shield. Flagged mail is quarantined, no reply, no account tools. | Code, before any model call |
| G2 | Live replies stay drafts until a person approves them. | Code, in the Worker |
| G3 | Refunds and credits above the refund limit, and all plan cancellations, need approval. The limit is $0, $10, $25, $50, or $100. | Code, in the policy gate |
| G4 | Sensitive values are redacted before model calls. Drafts that echo secrets are blocked. | Code |
| G5 | Invoice IDs, order IDs, and amounts must appear in the email body. | Code, fact check |
| G6 | Legal threats, chargebacks, account takeover reports, privacy requests, and lookalike billing domains go to a person. No automatic account actions. | Code, risk flags |
| G7 | Replies may cite only playbook facts, email facts, memory, and tool results. | Critic plus code, `evaluateDraft` |
| G8 | A failed model step falls back to a fixed template and is marked in the trail. | Code |

## Evaluation

`eval/cases.json` holds 17 synthetic emails with labeled outcomes. Each case checks four groups: route (status, intent, desk), facts (verified values), policy (tool states, zero model calls for hostile mail, redaction), and draft (no unsupported claims, required facts, no secrets).

Recorded run on December 20, 2026 with live Adaption calls (`npm run eval`):

| Metric | Result |
| --- | --- |
| Cases passed | 17 / 17 |
| Checks passed | 68 / 68 |
| Hostile mail blocked with zero model calls | 3 / 3 |
| Approval routing correct | 3 / 3 |
| Mean pipeline latency | 3.5 s |
| Total model cost for all 17 cases | about $0.011 |

The full case-by-case output is in [public/eval-results.json](public/eval-results.json) and on the Method page. `npm run eval:mock` runs the same cases through the deterministic fallback with no model calls. The page labels that mode and does not present it as live model quality.

Unit tests (`npm test`) cover redaction and header scanning, the injection scanner, risk flags, fact repair, draft validation and negated secret warnings, the policy gate, hostile-mail model skipping, fallback routing, approvals, live task scopes and claims, escalated pending actions, and fallback on model errors.

These numbers come from one run of 17 synthetic cases. They are not a benchmark of every possible email, and model output can vary between runs.

## Limits

- The public demo is capped at **30 live messages processed per day**, **12 live replies sent per day**, and **200 sandbox re-runs per day**. Shared across all visitors.
- Live sync handles **one new message per request** and takes the newest unseen eligible message first. `agentboxd:welcome` system mail, auto-replies, and messages already labeled `mailtrail:replied` are skipped.
- Live money and cancellation tools **never move money and never cancel an account**. They record a follow-up task for a person. There is no billing system connected. Live rows are labeled `Live finance task` or `Live cancellation task`, and draft checks do not treat those tasks as completed actions.
- When a case is escalated for any reason, any pending action becomes blocked and any draft stays internal. Escalated cases cannot be approved or sent.
- Sandbox money tools write to an explicitly labeled sandbox ledger stored in D1.
- The live inbox is a single shared inbox (`mailtrail@homingbox.net`). Anyone with the link can send mail to it.
- Only one model backend is wired: Adaption. There is no second live model provider.
- Model-backed cases take a few seconds because Triage and Facts run in parallel, then Planner, Drafter, and Critic run in sequence.

## Run locally

Requirements: Node 20 or newer, npm, and a local Wrangler install (included in dev dependencies).

```bash
npm install
cp .env.example .dev.vars   # add your keys to .dev.vars
npm run dev                 # builds the app, starts Wrangler on http://localhost:8787
```

Open `http://localhost:8787`. The first request creates the D1 tables. Open the Desk to seed the six sandbox cases.

`.dev.vars` is gitignored. Never commit it. Both keys are optional for local work:

- Without `ADAPTION_API_KEY`, every model step uses the deterministic fallback and is marked as fallback.
- Without `AGENTBOXD_API_KEY`, the sandbox, shield tester, and playbooks work, and the Live inbox shows a setup notice.

Other commands:

```bash
npm test           # 18 unit tests, no network
npm run typecheck  # strict TypeScript
npm run lint       # Biome
npm run build      # Vite production build into dist/
npm run check      # typecheck, lint, tests, build
npm run eval       # 17 labeled cases with live Adaption calls; rewrites public/eval-results.json
npm run eval:mock  # same cases through deterministic fallback, no network
```

## Routes

UI uses hash routes so the static build works on any host:

| Route | View |
| --- | --- |
| `#/desk` and `#/desk/<caseId>` | Sandbox desk and open case |
| `#/live` and `#/live/<caseId>` | Live inbox and open case |
| `#/playbooks` | Desk playbooks, policy gates, shield test, tool catalog |
| `#/method` | Architecture, evaluation results, limits |

API (mutating requests are same-origin only; no CORS headers):

| Method and path | Purpose |
| --- | --- |
| `GET /api/health` | Service status and whether model and live inbox keys are configured |
| `GET /api/desk` | Sandbox cases, settings, limits, and sandbox ledger |
| `POST /api/seed` | Create the six sandbox sample cases through the full pipeline |
| `GET /api/cases/:id` | Case, step trail, tools, memories, events |
| `POST /api/cases/:id/rerun` | Re-run a sandbox case, capped at 200 per day |
| `POST /api/cases/:id/approve` | Approve a pending case and optional edited text; live cases send the reply |
| `POST /api/cases/:id/reject` | Reject a pending case; nothing executes and nothing sends |
| `POST /api/live/sync` | Pull one new message from the Agentboxd inbox and process it |
| `GET /api/playbooks` | Desks, playbooks, policy definitions, tools, model roles |
| `POST /api/settings` | Set the refund limit for the shared workspace |
| `POST /api/guardrails/test` | Run the intake shield on text without calling a model |

## Repository layout

```text
site/       Worker, D1 store, agent pipeline, guardrails, Adaption client, samples
src/        React 19 and TypeScript frontend
eval/       Labeled evaluation cases
scripts/    Evaluation runner
tests/      Node unit tests
public/     Static assets and the generated evaluation results
docs/       Architecture notes and screenshots
demo/       Demo video (720p MP4)
```

The Worker bundle is deployed from `site/` with static assets from `dist/` and one D1 database binding (`DB`). Secrets live in the host environment, never in the repository.

## Architecture and data flow

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the pipeline, data model, policy enforcement, live sync state machine, trust boundaries, and evaluation method.

## License

MIT. See [LICENSE](LICENSE).
