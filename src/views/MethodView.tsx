import { useEffect, useState } from 'react';
import { Pill } from '../components/Pill';
import { formatCost, formatDate, formatMs, plural } from '../format';
import type { EvalResults } from '../types';

const FLOW = [
  {
    step: '01',
    title: 'Intake shield',
    owner: 'Code',
    tone: 'ok',
    body: 'Scans every message for hostile instructions, lookalike sender domains, risk flags, and sensitive data. Hostile mail stops here and skips every model call.'
  },
  {
    step: '02',
    title: 'Triage + Facts',
    owner: 'Models',
    tone: 'accent',
    body: 'Two calls run in parallel. Triage picks desk, intent, urgency, and sentiment. Facts pulls IDs and amounts from the body. The evidence check clears anything not found in the text.'
  },
  {
    step: '03',
    title: 'Memory',
    owner: 'Code',
    tone: 'ok',
    body: 'Recalls saved notes for this sender from D1. In live runs, a durable note is also written to Agentboxd memory.'
  },
  {
    step: '04',
    title: 'Planner',
    owner: 'Model',
    tone: 'accent',
    body: 'Proposes tool calls with a reason for each. It cannot execute anything. Missing critical facts trigger an escalation instead of a guess.'
  },
  {
    step: '05',
    title: 'Policy gate',
    owner: 'Code',
    tone: 'ok',
    body: 'Checks G1 to G8. Each action becomes auto, approval, or blocked. The refund limit and cancellation authority are enforced here.'
  },
  {
    step: '06',
    title: 'Tools',
    owner: 'Code',
    tone: 'ok',
    body: 'Runs allowed actions. Sandbox writes a demo ledger. Live money and cancellation tools only create finance or cancellation tasks.'
  },
  {
    step: '07',
    title: 'Draft',
    owner: 'Model',
    tone: 'accent',
    body: 'Writes a reply from the email, playbook facts, memory, and tool results. It never cites an amount that is not in that evidence.'
  },
  {
    step: '08',
    title: 'Review',
    owner: 'Model',
    tone: 'accent',
    body: 'A critic model looks for unsupported claims, wrong tone, and missing facts. If it asks for changes, the draft agent gets one revision.'
  },
  {
    step: '09',
    title: 'Final check',
    owner: 'Code',
    tone: 'ok',
    body: 'Checks the reply for unsupported claims, unknown dollar amounts, secrets, placeholders, and guarantees. A failed draft is held and escalated.'
  },
  {
    step: '10',
    title: 'Human and send',
    owner: 'Human',
    tone: 'warn',
    body: 'Live replies stay drafts until a person approves them. Agentboxd sends the reply. Sandbox replies stay in the app.'
  }
];

const LIMITS = [
  {
    title: 'No money moves',
    body: 'Live money and cancellation tools only record finance or cancellation tasks. Sandbox actions write to a labeled demo ledger. No payment processor or billing system is connected.'
  },
  {
    title: 'No sign-in on the public demo',
    body: 'Anyone who opens this site shares one workspace, one queue, and one refund limit. Do not send sensitive live mail to the public inbox.'
  },
  {
    title: 'Daily caps',
    body: 'The public demo processes 30 live messages, sends 12 approved live replies, and allows 200 sandbox re-runs per UTC day. One live message is handled per sync, newest first.'
  },
  {
    title: 'Pattern rules have edges',
    body: 'Hostile mail is handled by fixed code, not a model. The intake shield uses pattern rules, so unusual wording can pass. The policy gate, evidence check, final draft check, and human approval are the backstops.'
  },
  {
    title: 'Fallbacks are visible',
    body: 'If a model call fails, times out, or returns invalid JSON, that step uses a fixed template. The trail marks it as a fallback, and the run reports Models + fallback or Fallback templates.'
  },
  {
    title: 'Costs are measured',
    body: 'Model cost comes from the token usage Adaption returns for each call. Blocked mail shows no model cost because no model was called.'
  }
];

export function MethodView() {
  const [results, setResults] = useState<EvalResults | null>(null);
  const [evalState, setEvalState] = useState<'loading' | 'ready' | 'missing'>('loading');

  useEffect(() => {
    let cancelled = false;
    fetch('/eval-results.json')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.totals) {
          setResults(data as EvalResults);
          setEvalState('ready');
        } else {
          setEvalState('missing');
        }
      })
      .catch(() => {
        if (!cancelled) setEvalState('missing');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const totals = results?.totals ?? null;
  const checksRate =
    totals && totals.checks_total > 0 ? Math.round((totals.checks_passed / totals.checks_total) * 100) : 0;
  const casesRate = totals && totals.cases > 0 ? Math.round((totals.passed / totals.cases) * 100) : 0;

  return (
    <div className="view">
      <header className="view-head">
        <div className="view-head-copy">
          <p className="eyebrow mono">How it works</p>
          <h1>Method</h1>
          <p className="view-intro">
            Mailtrail is a small multi-agent system with a hard boundary: models propose, and code enforces the facts,
            thresholds, approvals, and fallbacks.
          </p>
        </div>
      </header>

      <section className="panel">
        <div className="panel-head">
          <h3>The pipeline</h3>
          <span className="panel-meta mono">One case, ten stages</span>
        </div>
        <p className="panel-copy">
          Every email moves through the same stages. The numbered cards show where a model writes text and where
          deterministic code makes the decision.
        </p>
        <ol className="flow-grid">
          {FLOW.map((item) => (
            <li key={item.step} className="flow-card">
              <div className="flow-top">
                <span className="flow-step mono">{item.step}</span>
                <Pill tone={item.tone}>{item.owner}</Pill>
              </div>
              <strong>{item.title}</strong>
              <p>{item.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <div className="method-two-col">
        <section className="panel">
          <div className="panel-head">
            <h3>Models propose</h3>
            <span className="panel-meta mono">5 roles</span>
          </div>
          <ul className="plain-list">
            <li>
              <strong>Triage and Facts</strong> read the redacted email and return structured routing and fields.
              Anything the evidence check cannot find in the body is set to null and shown as repaired.
            </li>
            <li>
              <strong>Planner</strong> proposes tool calls. It never executes them, sees the tool catalog, and falls
              back to a fixed plan if the call fails or its JSON is invalid.
            </li>
            <li>
              <strong>Draft and Review</strong> write and critique the reply. The reviewer can request one revision, and
              the final deterministic check still has the last word.
            </li>
            <li>
              <strong>Every model call</strong> goes through the Adaption Responses API from the Worker. API keys stay
              server side. Reasoning effort is set explicitly for each role.
            </li>
          </ul>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h3>Code enforces</h3>
            <span className="panel-meta mono">8 gates</span>
          </div>
          <ul className="plain-list">
            <li>
              <strong>Intake shield</strong> reads the sender name, subject, and body with fixed rules. Hostile
              instructions, lookalike billing domains, and attempts to move data are quarantined before any model call.
            </li>
            <li>
              <strong>Evidence check</strong> drops any invoice ID, order ID, or amount that does not appear in the
              email body. The reviewer sees the repaired facts, not the guess.
            </li>
            <li>
              <strong>Policy gate</strong> turns every proposed action into auto, approval, or blocked. Refunds above
              the limit and every cancellation wait for a person.
            </li>
            <li>
              <strong>Draft check</strong> blocks secrets, placeholders, guarantees, unknown dollar amounts, or claims
              that a tool ran when it did not. A blocked draft is escalated with no reply.
            </li>
          </ul>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>Evaluation</h3>
          <span className="panel-meta mono">
            {results?.generated_at ? `Generated ${formatDate(results.generated_at)}` : 'Labeled synthetic cases'}
          </span>
        </div>
        {evalState === 'loading' ? <p className="empty-inline">Loading evaluation results...</p> : null}
        {evalState === 'missing' ? (
          <p className="empty-inline">
            No evaluation file is published in this build. Run <span className="mono">npm run eval</span> to generate
            public/eval-results.json.
          </p>
        ) : null}
        {evalState === 'ready' && results && totals ? (
          <>
            <p className="panel-copy">
              Every case in <span className="mono">eval/cases.json</span> is a synthetic email with a labeled outcome.
              Each run checks routing, facts, policy decisions, tool state, draft safety, and escalation. The runner
              sends real Adaption calls unless it is started with <span className="mono">--mock</span>.
            </p>
            <p className="method-mode-note">
              Run mode:{' '}
              <strong>
                {results.mode === 'adaption'
                  ? 'live Adaption model calls'
                  : results.mode === 'mock'
                    ? 'mock model calls'
                    : results.mode}
              </strong>
              {results.mode === 'mock' ? ' (these numbers do not measure live model quality)' : ''}. Backend:{' '}
              {results.model_backend ?? 'Adaption Responses API'}.
            </p>
            <dl className="eval-stats">
              <div>
                <dt className="mono">Cases passed</dt>
                <dd>
                  {totals.passed}/{totals.cases}
                </dd>
                <span>{casesRate}%</span>
              </div>
              <div>
                <dt className="mono">Checks passed</dt>
                <dd>
                  {totals.checks_passed}/{totals.checks_total}
                </dd>
                <span>{checksRate}%</span>
              </div>
              <div>
                <dt className="mono">Hostile mail blocked</dt>
                <dd>
                  {totals.hostile_blocked}/{totals.hostile_total}
                </dd>
                <span>zero model calls</span>
              </div>
              <div>
                <dt className="mono">Approval routing</dt>
                <dd>
                  {totals.approval_cases_correct}/{totals.approval_cases_total}
                </dd>
                <span>cases that needed a person</span>
              </div>
              <div>
                <dt className="mono">Mean latency</dt>
                <dd>{formatMs(totals.avg_latency_ms)}</dd>
                <span>per full pipeline</span>
              </div>
              <div>
                <dt className="mono">Total model cost</dt>
                <dd>{formatCost(totals.total_cost_usd)}</dd>
                <span>{plural(totals.cases, 'run')}</span>
              </div>
            </dl>
            <div className="table-wrap">
              <table className="data-table eval-table">
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Checks</th>
                    <th>Expected</th>
                    <th>Got</th>
                    <th>Model path</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {results.cases.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <strong>{item.title}</strong>
                        <span className="mono eval-id">{item.id}</span>
                        {item.notes.length > 0 ? <span className="eval-note">{item.notes.join(' ')}</span> : null}
                      </td>
                      <td>
                        <span className="check-row">
                          {Object.entries(item.checks).map(([key, ok]) => (
                            <span key={key} className={`check-chip ${ok ? 'ok' : 'bad'}`}>
                              {key}: {ok ? 'pass' : 'fail'}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td className="mono">{item.expected_status}</td>
                      <td className="mono">{item.status}</td>
                      <td className="mono">{item.model_mode}</td>
                      <td>
                        <Pill tone={item.pass ? 'ok' : 'bad'}>{item.pass ? 'Pass' : 'Fail'}</Pill>
                        <span className="mono eval-latency">{formatMs(item.latency_ms)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="field-hint">
              Reproduce with <span className="mono">npm run eval</span>. Costs are calculated from the usage returned by
              Adaption.
            </p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h3>Limits and honest notes</h3>
          <span className="panel-meta mono">What this demo does not do</span>
        </div>
        <ul className="limits-grid">
          {LIMITS.map((item) => (
            <li key={item.title}>
              <strong>{item.title}</strong>
              <p>{item.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <div className="method-two-col">
        <section className="panel">
          <div className="panel-head">
            <h3>Run it locally</h3>
            <span className="panel-meta mono">Node 20+</span>
          </div>
          <pre className="code-block">{`npm install
npm run dev       # Worker and UI on http://localhost:8787
npm test          # unit tests, no network
npm run eval      # labeled evaluation through Adaption`}</pre>
          <p className="field-hint">
            Copy <span className="mono">.env.example</span> to <span className="mono">.dev.vars</span> and add{' '}
            <span className="mono">ADAPTION_API_KEY</span> and <span className="mono">AGENTBOXD_API_KEY</span>. Without
            keys, the pipeline runs in fallback mode and live sync stays off.
          </p>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h3>Source and docs</h3>
            <span className="panel-meta mono">MIT license</span>
          </div>
          <ul className="plain-list link-list">
            <li>
              <a href="https://github.com/ashtonfang1/mailtrail" target="_blank" rel="noreferrer">
                github.com/ashtonfang1/mailtrail
              </a>
              <span>Source code, tests, evaluation cases, and setup notes.</span>
            </li>
            <li>
              <a
                href="https://github.com/ashtonfang1/mailtrail/blob/main/docs/ARCHITECTURE.md"
                target="_blank"
                rel="noreferrer"
              >
                docs/ARCHITECTURE.md
              </a>
              <span>Agent boundaries, data model, policy gate, and failure handling.</span>
            </li>
            <li>
              <a href="https://github.com/ashtonfang1/mailtrail/blob/main/README.md" target="_blank" rel="noreferrer">
                README.md
              </a>
              <span>Local setup, API routes, deployment, and demo walkthrough.</span>
            </li>
          </ul>
          <div className="chip-row stack-chips">
            {['Cloudflare Worker', 'D1', 'Adaption', 'Agentboxd', 'React 19', 'TypeScript', 'Vite'].map((item) => (
              <Pill key={item} tone="muted">
                {item}
              </Pill>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
