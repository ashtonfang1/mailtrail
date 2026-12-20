import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../api';
import { CaseWorkspace, type DecisionError } from '../components/CaseWorkspace';
import { ErrorPanel, LoadingPanel } from '../components/Feedback';
import { QueueList } from '../components/QueueList';
import { formatUsd } from '../format';
import type { Route } from '../hooks/useHashRoute';
import type { CaseRecord, CaseSummary, Settings } from '../types';

type Phase = 'loading' | 'seeding' | 'ready' | 'error';
type Busy = 'approve' | 'reject' | 'rerun' | null;

function summaryPatch(record: CaseRecord): Partial<CaseSummary> {
  const c = record.case;
  return {
    status: c.status,
    approval_state: c.approval_state,
    summary: c.summary,
    model_mode: c.model_mode,
    sent_at: c.sent_at,
    updated_at: c.updated_at
  };
}

export function DeskView({ route }: { route: Route }) {
  const isNarrow = useMemo(() => window.matchMedia('(max-width: 899px)').matches, []);
  const [phase, setPhase] = useState<Phase>('loading');
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [settings, setSettings] = useState<Settings>({ refund_limit: 25 });
  const [deskError, setDeskError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(() => route.caseId);
  const [detail, setDetail] = useState<CaseRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [actionError, setActionError] = useState<DecisionError | null>(null);
  const deskRequest = useRef(0);
  const detailRequest = useRef(0);

  useEffect(() => {
    if (route.caseId) {
      setSelectedId(route.caseId);
    } else if (isNarrow) {
      setSelectedId(null);
      setDetail(null);
      setActionError(null);
    }
  }, [route.caseId, isNarrow]);

  const loadDesk = useCallback(async () => {
    const request = deskRequest.current + 1;
    deskRequest.current = request;
    setPhase('loading');
    setDeskError(null);
    try {
      const desk = await api.desk();
      if (request !== deskRequest.current) return;
      setSettings(desk.settings);
      if (desk.cases.length === 0) {
        setPhase('seeding');
        const seeded = await api.seed();
        if (request !== deskRequest.current) return;
        setCases(seeded.cases);
        setSettings(seeded.settings);
      } else {
        setCases(desk.cases);
      }
      setPhase('ready');
    } catch (error) {
      if (request !== deskRequest.current) return;
      setDeskError(errorMessage(error));
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    loadDesk();
    return () => {
      deskRequest.current += 1;
    };
  }, [loadDesk]);

  useEffect(() => {
    if (phase !== 'ready' || cases.length === 0) return;
    if (isNarrow) return;
    if (!selectedId || !cases.some((item) => item.id === selectedId)) {
      const first = cases[0].id;
      setSelectedId(first);
      window.history.replaceState(null, '', `#/desk/${first}`);
    }
  }, [phase, cases, selectedId, isNarrow]);

  const loadDetail = useCallback(async (id: string) => {
    const request = detailRequest.current + 1;
    detailRequest.current = request;
    setDetailLoading(true);
    setDetail(null);
    setDetailError(null);
    setActionError(null);
    try {
      const record = await api.getCase(id);
      if (request === detailRequest.current) setDetail(record);
    } catch (error) {
      if (request === detailRequest.current) setDetailError(errorMessage(error));
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) {
      detailRequest.current += 1;
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const selectCase = useCallback((id: string) => {
    setSelectedId(id);
    setActionError(null);
    if (window.location.hash !== `#/desk/${id}`) window.location.hash = `#/desk/${id}`;
  }, []);

  const backToQueue = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setActionError(null);
    if (window.location.hash !== '#/desk') window.location.hash = '#/desk';
  }, []);

  const applyRecord = useCallback((record: CaseRecord) => {
    setDetail(record);
    setCases((previous) =>
      previous.map((item) => (item.id === record.case.id ? { ...item, ...summaryPatch(record) } : item))
    );
  }, []);

  const handleDecision = useCallback(
    async (decision: 'approve' | 'reject', text?: string) => {
      if (!detail) return;
      setBusy(decision);
      setActionError(null);
      try {
        const result = await api.decide(detail.case.id, { decision, text });
        applyRecord(result.case);
      } catch (error) {
        if (error instanceof ApiError) setActionError({ message: error.message, issues: error.issues });
        else setActionError({ message: errorMessage(error) });
      } finally {
        setBusy(null);
      }
    },
    [detail, applyRecord]
  );

  const handleRerun = useCallback(async () => {
    if (!detail) return;
    setBusy('rerun');
    setActionError(null);
    try {
      const result = await api.rerun(detail.case.id);
      applyRecord(result.case);
    } catch (error) {
      if (error instanceof ApiError) setActionError({ message: error.message, issues: error.issues });
      else setActionError({ message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }, [detail, applyRecord]);

  const pendingCount = cases.filter((item) => item.status === 'awaiting_approval').length;

  return (
    <div className={`view ${selectedId && isNarrow ? 'has-selection-mobile' : ''}`}>
      <header className="view-head">
        <div className="view-head-copy">
          <p className="eyebrow mono">Sandbox desk</p>
          <h1>Desk</h1>
          <p className="view-intro">
            Six synthetic emails run through the full agent pipeline. Approve or reject where policy asks, then open the
            trail to see how each decision was reached.
          </p>
        </div>
        {phase === 'ready' ? (
          <dl className="view-stats">
            <div>
              <dt className="mono">Waiting</dt>
              <dd>{pendingCount}</dd>
            </div>
            <div>
              <dt className="mono">Cases</dt>
              <dd>{cases.length}</dd>
            </div>
            <div>
              <dt className="mono">Refund limit</dt>
              <dd>{formatUsd(settings.refund_limit)}</dd>
            </div>
          </dl>
        ) : null}
      </header>

      {phase === 'loading' ? (
        <LoadingPanel title="Opening the desk" body="Loading the sandbox queue and the latest policy settings." />
      ) : null}

      {phase === 'seeding' ? (
        <LoadingPanel
          title="Running the sandbox emails"
          body="Six synthetic messages are moving through Intake, Triage, Facts, Memory, Planner, Policy, Draft, and Review with Adaption models. This takes about ten seconds."
        />
      ) : null}

      {phase === 'error' ? (
        <ErrorPanel
          title="The sandbox did not load"
          message={deskError ?? 'The server did not respond.'}
          onRetry={() => loadDesk()}
        />
      ) : null}

      {phase === 'ready' ? (
        <div className={`split-layout ${selectedId ? 'has-selection' : ''}`}>
          <aside className="queue-col" aria-label="Sandbox queue">
            <div className="queue-col-head">
              <h2>Sandbox inbox</h2>
              <a className="queue-policy-link" href="#/playbooks">
                Refund limit {formatUsd(settings.refund_limit)}
              </a>
            </div>
            <QueueList
              cases={cases}
              selectedId={selectedId}
              onSelect={selectCase}
              emptyTitle="No sandbox cases yet"
              emptyBody="Seed the desk to run the six synthetic emails through the pipeline."
            />
            <p className="sandbox-note">
              Northstar Coffee, its plans, customers, and ledgers are fictional. Sandbox actions are recorded in a local
              demo ledger and no email leaves the app.
            </p>
          </aside>

          <div className="work-col">
            {detail ? (
              <CaseWorkspace
                key={detail.case.id}
                record={detail}
                busy={busy}
                error={actionError}
                showBack={isNarrow}
                onBack={backToQueue}
                onDecision={handleDecision}
                onRerun={handleRerun}
              />
            ) : detailError ? (
              <ErrorPanel
                title="The case did not load"
                message={detailError}
                onRetry={() => {
                  if (selectedId) loadDetail(selectedId);
                }}
              />
            ) : detailLoading || selectedId ? (
              <LoadingPanel
                compact
                title="Loading case"
                body="Reading the agent trail, tool calls, and policy checks."
              />
            ) : (
              <div className="empty-work">
                <strong>Select a case from the queue.</strong>
                <p>Each case shows the draft, the agent trail, the tool calls, and every policy check.</p>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
