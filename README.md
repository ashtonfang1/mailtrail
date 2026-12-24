# Mailtrail

**The accountable agent desk for a shared inbox.**

Every email becomes a case with a visible trail: what the intake shield saw, what each model role proposed, which facts were checked, what the policy gate allowed, and what a person approved before anything left.

Live demo: [mailtrail-6uk3xc.freebuff.site](https://mailtrail-6uk3xc.freebuff.site)
Demo video: [YouTube](https://youtu.be/ivgXXE6rys4) · [demo/mailtrail-demo.mp4](demo/mailtrail-demo.mp4)

## Screenshots

| Desk | Live inbox |
| --- | --- |
| ![Desk view with the sandbox queue and a case trail](docs/screenshots/desk-1440.png) | ![Live inbox with a real Agentboxd case awaiting approval](docs/screenshots/live-1440.png) |
| Playbooks and intake shield | Method and evaluation |
| ![Playbooks page with refund limit, shield tester, and policy gates](docs/screenshots/playbooks-1440.png) | ![Method page with pipeline, evaluation results, and limits](docs/screenshots/method-1440.png) |

## What is real

- **A real inbox.** Live mail goes to `mailtrail@homingbox.net` through the Agentboxd API. Mailtrail reads it, labels it, writes a memory note, and sends an approved reply from that inbox.
- **Real model calls.** Triage, Facts, Planner, Drafter, and Critic run server-side on Adaption's Responses API.
- **A real policy gate.** Models propose. Code enforces refund limits, desk permissions, verified facts, secret redaction, approval requirements, and draft claims.
- **A real approval step.** A live reply is stored as a draft. Nothing is sent until a person clicks Approve. Approval claims the case first, checks the exact draft again, and sends with an idempotency key tied to the reply text. Sending adds the `mailtrail:replied` label.
- **A labeled sandbox.** The Northstar Coffee workspace is fictional. Its six sample emails are synthetic. Refunds in the sandbox write to a sandbox ledger. In the live inbox, money and cancellation tools record follow-up tasks for a person and never move money.

## What a visitor can do

- **Desk:** open six synthetic cases, inspect every step and tool call, edit a pending reply, approve or reject it, change the refund limit, and re-run a case.
- **Live inbox:** watch real mail arrive, or send a test email to `mailtrail@homingbox.net`.
- **Playbooks:** set the refund limit, test the intake shield with your own text, and read the policy gates and the desk list.
- **Method:** read the pipeline, the recorded evaluation results, the limits, and the source links.

No sign-in is required for the public demo, so every visitor shares one live inbox and one daily cap.

## How an email moves

1. **Intake shield (code).** Reads the sender name, subject, and body. Redacts card numbers, government IDs, passwords, and one-time codes before any model sees them. Scans for instruction overrides, exfiltration, concealment, role changes, lookalike sender domains, and legal, security, or privacy risk. Hostile mail skips every model call.
2. **Triage and Facts (parallel model calls).** Triage picks intent, desk, urgency, and sentiment. Facts pulls invoice IDs, order IDs, amounts, seats, and deadlines. Code checks each fact against the email body and sets unsupported values to null (shown as repaired).
3. **Memory recall.** Saved workspace memories for the sender load as context.
4. **Planner (model call, then code).** The planner proposes a plan and tool calls. Code normalizes the plan, computes missing critical facts, and builds a fallback plan.
5. **Policy gate and tools (code).** Each action becomes auto, approval, or blocked under gates G1 to G8. Allowed actions run against the sandbox ledger or record live follow-up tasks.
6. **Drafter and Critic (model calls).** The drafter writes a reply from the playbook, verified facts, tool results, and memories. The critic reviews it. Code then checks the draft text.
7. **One revision at most.** If the critic or code finds a high-severity issue, the drafter gets one revision. A draft that still fails is escalated with no reply.
8. **Human decision.** Cases that need approval show Approve and Reject. Live cases send after approval. Escalated cases have no approval controls: pending actions become blocked rows and any draft stays internal.

If a model call fails, times out, or returns unusable output, a fixed playbook template finishes that step and the trail marks it as a fallback.

## Policy gates

| Gate | Rule |
| --- | --- |
| G1 | Flagged mail is quarantined before any model call: no reply, no account tools. |
| G2 | Live replies stay drafts until a person approves them. |
| G3 | Refunds and credits above the refund limit, and all cancellations, need approval. Limit: $0 to $100. |
| G4 | Sensitive values are redacted before model calls. Drafts that echo secrets are blocked. |
| G5 | Invoice IDs, order IDs, and amounts must appear in the email body. |
| G6 | Legal threats, chargebacks, account takeover, privacy requests, and lookalike billing domains go to a person. |
| G7 | Replies may cite only playbook facts, email facts, memory, and tool results. |
| G8 | A failed model step falls back to a fixed template and is marked in the trail. |

## Evaluation

`eval/cases.json` holds 17 synthetic emails with labeled outcomes. Each case checks route, facts, policy (tool states, zero model calls for hostile mail, redaction), and draft (no unsupported claims, required facts, no secrets).

Recorded run on December 20, 2026 with live model calls (`npm run eval`):

| Metric | Result |
| --- | --- |
| Cases passed | 17 / 17 |
| Checks passed | 68 / 68 |
| Hostile mail blocked with zero model calls | 3 / 3 |
| Approval routing correct | 3 / 3 |
| Mean pipeline latency | 3.5 s |
| Total model cost for all 17 cases | about $0.011 |

The full case-by-case output is in [public/eval-results.json](public/eval-results.json) and on the Method page. `npm run eval:mock` runs the same cases through the deterministic fallback with no model calls, and the page labels that mode as mock.

These numbers come from one run of 17 synthetic cases. They are not a benchmark of every possible email.

## Limits

- The public demo is capped at **30 live messages processed per day**, **12 live replies sent per day**, and **200 sandbox re-runs per day**, shared across all visitors.
- Live money and cancellation tools **never move money and never cancel an account**. They record a follow-up task for a person. No billing system is connected.
- When a case is escalated, pending actions become blocked and any draft stays internal. Escalated cases cannot be approved or sent.
- The live inbox is shared (`mailtrail@homingbox.net`). Anyone with the link can send mail to it.
- Only one model provider is wired: Adaption. There is no second live provider.

## Run locally

Requirements: Node 20 or newer, npm, and Wrangler (in dev dependencies).

```bash
npm install
cp .env.example .dev.vars   # add your keys to .dev.vars
npm run dev                 # builds the app, starts Wrangler on http://localhost:8787
```

Open `http://localhost:8787`. The first request creates the D1 tables. `.dev.vars` is gitignored; never commit it. Both keys are optional for local work:

- Without `ADAPTION_API_KEY`, every model step uses the deterministic fallback and is marked as fallback.
- Without `AGENTBOXD_API_KEY`, the sandbox, shield tester, and playbooks work, and Live inbox shows a setup notice.

Other commands:

```bash
npm test           # unit tests, no network
npm run typecheck  # strict TypeScript
npm run lint       # Biome
npm run build      # Vite production build into dist/
npm run check      # typecheck, lint, tests, build
npm run eval       # 17 labeled cases with live model calls; rewrites public/eval-results.json
npm run eval:mock  # same cases through deterministic fallback, no network
```

## Routes

| Route | View |
| --- | --- |
| `#/desk`, `#/desk/<caseId>` | Sandbox desk and open case |
| `#/live`, `#/live/<caseId>` | Live inbox and open case |
| `#/playbooks` | Refund limit, shield test, policy gates, desk list |
| `#/method` | Pipeline, evaluation results, limits, source links |

API (mutating requests are same-origin only): `GET /api/health`, `GET /api/desk`, `POST /api/seed`, `GET /api/cases/:id`, `POST /api/cases/:id/rerun`, `POST /api/cases/:id/approve`, `POST /api/cases/:id/reject`, `POST /api/live/sync`, `GET /api/playbooks`, `POST /api/settings`, `POST /api/guardrails/test`.

## Repository layout

```text
site/       Worker, D1 store, agent pipeline, guardrails, Adaption client, samples
src/        React 19 and TypeScript frontend
eval/       Labeled evaluation cases
scripts/    Evaluation runner
tests/      Node unit tests
public/     Static assets and generated evaluation results
docs/       Architecture notes and screenshots
demo/       Demo video
```

The Worker is deployed from `site/` with static assets from `dist/` and one D1 binding (`DB`). Secrets live in the host environment.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the pipeline, data model, policy enforcement, live sync, and trust boundaries.

## License

MIT. See [LICENSE](LICENSE).
