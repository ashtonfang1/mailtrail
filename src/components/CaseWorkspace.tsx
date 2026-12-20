import { useEffect, useState } from 'react';
import {
  displayValue,
  formatCost,
  formatMs,
  formatTime,
  formatTokens,
  humanKey,
  intentLabel,
  modelModeLabel,
  modelModeTone,
  signalLabel,
  statusLabel,
  statusTone,
  titleCase,
  verdictLabel,
  verdictTone
} from '../format';
import type { CaseRecord, Step, ToolCall } from '../types';
import { ArrowLeftIcon, CheckIcon, RefreshIcon, ShieldIcon, XIcon } from './Icons';
import { Pill } from './Pill';

export interface DecisionError {
  message: string;
  issues?: Array<{ code?: string; severity?: string; note?: string }>;
}

type Busy = 'approve' | 'reject' | 'rerun' | null;

function roleLabel(step: Step): string {
  if (step.role === 'model') return step.model ?? 'Model';
  if (step.role === 'guardrail') return 'Code guardrail';
  if (step.role === 'code') return 'Deterministic code';
  if (step.role === 'skipped') return 'Skipped';
  return titleCase(step.role);
}

function toolGateLabel(tool: ToolCall): string {
  if (tool.rule === 'Live') return 'Live inbox';
  if (tool.gate === 'human') return 'Human approval';
  if (tool.rule) return `Gate ${tool.rule}`;
  if (tool.gate === 'approval') return 'Approval gate';
  if (tool.gate === 'blocked') return 'Blocked by gate';
  return 'Auto gate';
}

function StepItem({ step, last }: { step: Step; last: boolean }) {
  const tone = verdictTone(step.status);
  const hasOutput = step.output !== null && step.output !== undefined && step.role !== 'skipped';
  const modelMeta =
    step.role === 'model'
      ? `${formatMs(step.latency_ms)} · ${formatTokens(step.tokens_in + step.tokens_out)} tokens · ${formatCost(step.cost_usd)}`
      : '';
  return (
    <li className={`trail-step ${last ? 'is-last' : ''}`}>
      <div className="trail-rail" aria-hidden="true">
        <span className="trail-node mono">{step.seq}</span>
      </div>
      <div className="trail-body">
        <div className="trail-top">
          <span className="trail-agent">{step.title || step.agent}</span>
          <Pill tone={tone}>{verdictLabel(step.status)}</Pill>
          <span className={`trail-role mono ${step.role === 'model' ? 'is-model' : ''}`}>{roleLabel(step)}</span>
        </div>
        <p className="trail-summary">{step.summary}</p>
        {modelMeta ? <p className="trail-meta mono">{modelMeta}</p> : null}
        {hasOutput ? (
          <details className="inspect">
            <summary>Inspect output</summary>
            <pre>{JSON.stringify(step.output, null, 2)}</pre>
          </details>
        ) : null}
      </div>
    </li>
  );
}

function ToolItem({ tool, isLive }: { tool: ToolCall; isLive: boolean }) {
  const note = tool.result && typeof tool.result.note === 'string' ? tool.result.note : '';
  const content = tool.result && typeof tool.result.content === 'string' ? tool.result.content : '';
  const scope = isLive && tool.scope === 'Sandbox ledger' ? 'Live finance task' : tool.scope;
  return (
    <li className="tool-row">
      <div className="tool-head">
        <code className="tool-name">{tool.tool}</code>
        <Pill tone={verdictTone(tool.status)}>{verdictLabel(tool.status)}</Pill>
        <span className="tool-scope">{scope}</span>
        <span className="tool-gate mono">{toolGateLabel(tool)}</span>
      </div>
      {tool.reason ? <p className="tool-reason">{tool.reason}</p> : null}
      {note ? <p className="tool-note">{note}</p> : null}
      {!note && content ? <p className="tool-note">Note saved: {content}</p> : null}
      <details className="inspect">
        <summary>Arguments and result</summary>
        <pre>{JSON.stringify({ arguments: tool.args, result: tool.result }, null, 2)}</pre>
      </details>
    </li>
  );
}

export function CaseWorkspace({
  record,
  busy,
  error,
  showBack,
  onBack,
  onDecision,
  onRerun
}: {
  record: CaseRecord;
  busy: Busy;
  error: DecisionError | null;
  showBack: boolean;
  onBack: () => void;
  onDecision: (decision: 'approve' | 'reject', text?: string) => void;
  onRerun?: () => void;
}) {
  const c = record.case;
  const isLive = c.source === 'live';
  const [draft, setDraft] = useState(c.reply_body ?? '');

  useEffect(() => {
    setDraft(c.reply_body ?? '');
  }, [c.reply_body]);

  const pending = c.approval_state === 'pending';
  const pendingTools = record.tools.filter((tool) => tool.status === 'awaiting_approval');
  const hasDraft = Boolean(c.reply_body);
  const draftChanged = hasDraft && draft.trim() !== (c.reply_body ?? '').trim();
  const approveDisabled = busy !== null || (hasDraft && draft.trim().length < 20);
  const approveLabel =
    busy === 'approve'
      ? isLive && hasDraft
        ? 'Sending...'
        : 'Approving...'
      : isLive
        ? hasDraft
          ? 'Approve and send'
          : 'Approve actions'
        : pendingTools.length === 1
          ? 'Approve action'
          : 'Approve actions';

  const factRows = Object.entries(c.facts ?? {}).filter(([, value]) => {
    if (value === null || value === undefined || value === '') return false;
    if (Array.isArray(value) && value.length === 0) return false;
    return true;
  });

  const signalChips: Array<{ label: string; tone: string }> = [
    ...c.injection_signals.map((signal) => ({ label: `Injection: ${signalLabel(signal)}`, tone: 'bad' })),
    ...c.risk_flags.map((flag) => ({ label: signalLabel(flag), tone: 'warn' })),
    ...c.sensitive_types.map((type) => ({ label: `Redacted: ${type}`, tone: 'info' }))
  ];

  const modelCalls = record.steps.filter((step) => step.role === 'model' && step.model).length;

  return (
    <article className="workspace" aria-label={`Case: ${c.subject}`}>
      {showBack ? (
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeftIcon size={16} />
          Back to queue
        </button>
      ) : null}

      <header className="case-head">
        <div className="case-tags">
          <Pill tone={statusTone(c.status, c.approval_state)}>{statusLabel(c.status, c.approval_state)}</Pill>
          <Pill tone={c.risk === 'high' ? 'bad' : c.risk === 'medium' ? 'warn' : 'muted'}>
            {titleCase(c.risk)} risk
          </Pill>
          <Pill tone={modelModeTone(c.model_mode)}>{modelModeLabel(c.model_mode)}</Pill>
          <span className={`source-tag mono ${isLive ? 'is-live' : ''}`}>
            {isLive ? 'Live email' : 'Synthetic sample'}
          </span>
        </div>
        <h2 className="case-subject">{c.subject}</h2>
        <p className="case-sender">
          <strong>{c.from_name}</strong>
          <span className="mono">{c.from_email}</span>
          <span className="dot-sep" aria-hidden="true">
            ·
          </span>
          <span>{formatTime(c.received_at)}</span>
        </p>
        <dl className="case-route">
          <div>
            <dt>Desk</dt>
            <dd>{c.desk}</dd>
          </div>
          <div>
            <dt>Intent</dt>
            <dd>{intentLabel(c.intent)}</dd>
          </div>
          <div>
            <dt>Urgency</dt>
            <dd>{c.urgency}/5</dd>
          </div>
          {c.sentiment ? (
            <div>
              <dt>Sentiment</dt>
              <dd>{titleCase(c.sentiment)}</dd>
            </div>
          ) : null}
          {c.confidence !== null && c.confidence !== undefined ? (
            <div>
              <dt>Route confidence</dt>
              <dd>{Math.round(Number(c.confidence) * (Number(c.confidence) <= 1 ? 100 : 1))}%</dd>
            </div>
          ) : null}
        </dl>
        {c.summary ? <p className="case-summary">{c.summary}</p> : null}
      </header>

      {c.status === 'escalated' ? (
        <div className="notice notice-bad" role="status">
          <ShieldIcon size={20} />
          <div>
            <strong>
              {hasDraft
                ? isLive
                  ? 'Held for a human. Draft stays internal.'
                  : 'Escalated to a person. Draft stays internal.'
                : isLive
                  ? 'Held for a human. No reply was sent.'
                  : 'Escalated with no reply.'}
            </strong>
            <p>
              {c.escalation_reason ?? 'A guardrail stopped the normal flow and routed this case to a person.'}
              {hasDraft ? ' This draft cannot be sent from the public demo.' : ''}
            </p>
          </div>
        </div>
      ) : null}
      {c.status === 'sent' ? (
        <div className="notice notice-ok" role="status">
          <CheckIcon size={20} />
          <div>
            <strong>Reply sent through Agentboxd.</strong>
            <p>
              Approved {formatTime(c.approved_at)}. Sent {formatTime(c.sent_at)} to {c.from_email}.
              {c.sent_message_id ? ` Message ID ${c.sent_message_id}.` : ''}
            </p>
          </div>
        </div>
      ) : null}
      {c.status === 'rejected' ? (
        <div className="notice notice-neutral" role="status">
          <XIcon size={20} />
          <div>
            <strong>Rejected by a human.</strong>
            <p>Nothing was sent or executed. Re-run the sandbox case to test another decision.</p>
          </div>
        </div>
      ) : null}
      {c.status === 'ready' && c.approval_state === 'approved' ? (
        <div className="notice notice-ok" role="status">
          <CheckIcon size={20} />
          <div>
            <strong>Human approved.</strong>
            <p>
              {isLive
                ? 'The queued actions were approved. No money moved and no external account was changed.'
                : 'The queued actions were recorded in the sandbox ledger. No email left the app.'}
            </p>
          </div>
        </div>
      ) : null}

      <section className="panel reply-panel">
        <div className="panel-head">
          <h3>Reply draft</h3>
          <span className="panel-meta mono">
            {c.reply_subject ? c.reply_subject : hasDraft ? 'No subject line' : 'No draft'}
            {c.draft_revision > 0 ? ` · revision ${c.draft_revision + 1}` : ''}
          </span>
        </div>

        {pending ? (
          hasDraft ? (
            <>
              <label className="sr-only" htmlFor="reply-editor">
                Reply text
              </label>
              <textarea
                id="reply-editor"
                className="reply-editor"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={13}
                spellCheck
                disabled={busy !== null}
              />
              <p className="field-hint">
                You can edit the reply. The server checks the text again before{' '}
                {isLive ? 'sending' : 'accepting the decision'}.
              </p>
              {isLive ? (
                <p className="field-hint is-strong">
                  Approving sends this text to {c.from_email} through Agentboxd. It cannot be unsent.
                </p>
              ) : (
                <p className="field-hint">
                  Approving records the queued actions in the sandbox ledger. No email leaves the app.
                </p>
              )}
            </>
          ) : (
            <p className="empty-inline">
              {pendingTools.length > 0
                ? 'This case has queued actions and no reply draft. Nothing is emailed in the sandbox.'
                : 'This case has no draft reply.'}
            </p>
          )
        ) : c.reply_body && c.status !== 'rejected' ? (
          <div className="reply-body">{c.reply_body}</div>
        ) : (
          <p className="empty-inline">
            {c.status === 'escalated'
              ? 'No reply was drafted. This case is held for a person.'
              : c.status === 'rejected'
                ? 'The draft was rejected and not sent.'
                : 'No reply is attached to this case.'}
          </p>
        )}

        {c.status === 'rejected' && c.reply_body ? (
          <details className="inspect original-draft">
            <summary>Show the draft that was not sent</summary>
            <pre>{c.reply_body}</pre>
          </details>
        ) : null}

        {pending ? (
          <>
            {error ? (
              <div className="inline-error" role="alert">
                <strong>{error.message}</strong>
                {error.issues && error.issues.length > 0 ? (
                  <ul>
                    {error.issues.map((issue, index) => (
                      <li key={`${issue.code ?? 'issue'}-${index}`}>{issue.note ?? issue.code ?? 'Check failed.'}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            <div className="action-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={approveDisabled}
                onClick={() => onDecision('approve', draftChanged ? draft : undefined)}
              >
                {approveLabel}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy !== null}
                onClick={() => onDecision('reject')}
              >
                {busy === 'reject' ? 'Rejecting...' : 'Reject'}
              </button>
              {isLive && pendingTools.length > 0 ? (
                <span className="field-hint action-hint">
                  Money and cancellation tools only create finance tasks. Nothing moves automatically.
                </span>
              ) : null}
            </div>
          </>
        ) : null}
      </section>

      {!pending && error ? (
        <div className="inline-error" role="alert">
          <strong>{error.message}</strong>
        </div>
      ) : null}

      <div className="workspace-cols">
        <div className="col-main">
          <section className="panel">
            <div className="panel-head">
              <h3>Agent trail</h3>
              <span className="panel-meta mono">
                {record.steps.length} steps · {modelCalls} model calls · {formatMs(c.latency_ms)}
              </span>
            </div>
            <ol className="trail">
              {record.steps.map((step, index) => (
                <StepItem
                  key={`${step.case_id ?? c.id}-${step.seq}-${step.agent_key}`}
                  step={step}
                  last={index === record.steps.length - 1}
                />
              ))}
            </ol>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h3>Tool calls</h3>
              <span className="panel-meta mono">{record.tools.length} recorded</span>
            </div>
            {record.tools.length === 0 ? (
              <p className="empty-inline">No tools were called for this case.</p>
            ) : (
              <ul className="tool-list">
                {record.tools.map((tool, index) => (
                  <ToolItem
                    key={`${tool.case_id ?? c.id}-${tool.seq}-${tool.tool}-${index}`}
                    tool={tool}
                    isLive={isLive}
                  />
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="col-side">
          <section className="panel">
            <h3>Case facts</h3>
            {factRows.length === 0 ? (
              <p className="empty-inline">No structured facts were kept for this case.</p>
            ) : (
              <dl className="facts">
                {factRows.map(([key, value]) => (
                  <div key={key}>
                    <dt>{humanKey(key)}</dt>
                    <dd>{displayValue(key, value)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {c.facts_repaired.length > 0 ? (
              <p className="fact-note">Evidence check cleared unsupported fields: {c.facts_repaired.join(', ')}.</p>
            ) : null}
          </section>

          <section className="panel">
            <h3>Signals</h3>
            {signalChips.length === 0 ? (
              <p className="empty-inline">No injection signals, risk flags, or sensitive data patterns.</p>
            ) : (
              <div className="chip-row">
                {signalChips.map((chip, index) => (
                  <Pill key={`${chip.label}-${index}`} tone={chip.tone}>
                    {chip.label}
                  </Pill>
                ))}
              </div>
            )}
            {c.label ? <p className="panel-foot mono">Source label: {c.label}</p> : null}
            {c.gate_summary ? <p className="fact-note">{c.gate_summary}</p> : null}
          </section>

          <section className="panel">
            <h3>Recalled memory</h3>
            {c.memory_notes.length === 0 ? (
              <p className="empty-inline">No earlier notes for this sender.</p>
            ) : (
              <ul className="memory-list">
                {c.memory_notes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <h3>Policy checks</h3>
            <ul className="policy-list">
              {c.policy_checks.map((check) => (
                <li key={check.id}>
                  <div className="policy-head">
                    <span className="mono policy-id">{check.id}</span>
                    <span className="policy-title">{check.title}</span>
                    <Pill tone={verdictTone(check.verdict)}>{verdictLabel(check.verdict)}</Pill>
                  </div>
                  <p>{check.note}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel panel-quiet">
            <h3>Run details</h3>
            <dl className="facts facts-compact">
              <div>
                <dt>Model mode</dt>
                <dd>{modelModeLabel(c.model_mode)}</dd>
              </div>
              <div>
                <dt>Latency</dt>
                <dd>{formatMs(c.latency_ms)}</dd>
              </div>
              <div>
                <dt>Tokens</dt>
                <dd>
                  {formatTokens(c.tokens_in)} in · {formatTokens(c.tokens_out)} out
                </dd>
              </div>
              <div>
                <dt>Model cost</dt>
                <dd>{formatCost(c.cost_usd)}</dd>
              </div>
              <div>
                <dt>Draft revisions</dt>
                <dd>{c.draft_revision}</dd>
              </div>
              <div>
                <dt>Case ID</dt>
                <dd className="mono">{c.id}</dd>
              </div>
            </dl>
            {!isLive && onRerun ? (
              <div className="rerun-row">
                <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={onRerun}>
                  <RefreshIcon size={15} />
                  {busy === 'rerun' ? 'Re-running pipeline...' : 'Re-run case'}
                </button>
                <span className="field-hint">Runs the agents again with the current refund limit.</span>
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </article>
  );
}
