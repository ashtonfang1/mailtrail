import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../api';
import { CaseWorkspace, type DecisionError } from '../components/CaseWorkspace';
import { ErrorPanel, LoadingPanel } from '../components/Feedback';
import { CheckIcon, CopyIcon, RefreshIcon } from '../components/Icons';
import { QueueList } from '../components/QueueList';
import { formatClock } from '../format';
import type { Route } from '../hooks/useHashRoute';
import type { CaseRecord, CaseSummary } from '../types';

type Busy = 'approve' | 'reject' | null;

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

export function LiveView({ route }: { route: Route }) {
  const isNarrow = useMemo(() => window.matchMedia('(max-width: 899px)').matches, []);
  const [loaded, setLoaded] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [address, setAddress] = useState('mailtrail@homingbox.net');
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [processedToday, setProcessedToday] = useState(0);
  const [sentToday, setSentToday] = useState(0);
  const [capReached, setCapReached] = useState(false);
  const [limits, setLimits] = useState({ live_process_per_day: 30, live_sends_per_day: 12 });
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [lastNote, setLastNote] = useState<string | null>(null);
  const [copyLabel, setCopyLabel] = useState('Copy address');
  const [selectedId, setSelectedId] = useState<string | null>(() => route.caseId);
  const [detail, setDetail] = useState<CaseRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [actionError, setActionError] = useState<DecisionError | null>(null);
  const inFlight = useRef(false);
  const detailRequest = useRef(0);
  const selectedIdRef = useRef(selectedId);
  const busyRef = useRef(busy);

  useEffect(() => {
    if (route.caseId) {
      setSelectedId(route.caseId);
    } else if (isNarrow) {
      setSelectedId(null);
      setDetail(null);
      setActionError(null);
    }
  }, [route.caseId, isNarrow]);

  useEffect(() => {
    let cancelled = false;
    api
      .desk()
      .then((desk) => {
        if (cancelled) return;
        setAddress(desk.meta.inbox.address);
        setLimits({
          live_process_per_day: desk.meta.limits.live_process_per_day,
          live_sends_per_day: desk.meta.limits.live_sends_per_day
        });
      })
      .catch(() => {
        // Keep the default address and limits. The sync call below reports real errors.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const refreshDetail = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || busyRef.current) return;
    try {
      const record = await api.getCase(id);
      setDetail((previous) => (previous && previous.case.id === id ? record : previous));
    } catch {
      // Keep the current detail. The next sync or manual selection can retry.
    }
  }, []);

  const sync = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSyncing(true);
    setSyncError(null);
    try {
      const result = await api.liveSync();
      setConfigured(result.configured);
      setAddress(result.address);
      setCases(result.cases);
      setProcessedToday(result.processedToday);
      setSentToday(result.sentToday);
      setCapReached(result.capReached);
      setLastSyncedAt(new Date());
      void refreshDetail();
      if (result.processed && result.processed > 0) {
        const queued = result.queued && result.queued > 0 ? ` ${result.queued} more waiting in the inbox.` : '';
        setLastNote(`New mail handled.${queued}`);
      } else if (result.queued && result.queued > 0) {
        setLastNote(`${result.queued} message(s) waiting for the next check.`);
      }
    } catch (error) {
      setSyncError(errorMessage(error));
    } finally {
      inFlight.current = false;
      setSyncing(false);
      setLoaded(true);
    }
  }, [refreshDetail]);

  useEffect(() => {
    sync();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') sync();
    }, 12000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sync]);

  useEffect(() => {
    if (!loaded || cases.length === 0) return;
    if (isNarrow) return;
    if (!selectedId || !cases.some((item) => item.id === selectedId)) {
      const first = cases[0].id;
      setSelectedId(first);
      window.history.replaceState(null, '', `#/live/${first}`);
    }
  }, [loaded, cases, selectedId, isNarrow]);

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
    if (window.location.hash !== `#/live/${id}`) window.location.hash = `#/live/${id}`;
  }, []);

  const backToQueue = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setActionError(null);
    if (window.location.hash !== '#/live') window.location.hash = '#/live';
  }, []);

  const copyAddress = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopyLabel('Copied');
      window.setTimeout(() => setCopyLabel('Copy address'), 2000);
    } catch {
      setCopyLabel('Select the address to copy');
    }
  }, [address]);

  const handleDecision = useCallback(
    async (decision: 'approve' | 'reject', text?: string) => {
      if (!detail) return;
      setBusy(decision);
      setActionError(null);
      try {
        const result = await api.decide(detail.case.id, { decision, text });
        setDetail(result.case);
        setCases((previous) =>
          previous.map((item) => (item.id === result.case.case.id ? { ...item, ...summaryPatch(result.case) } : item))
        );
        setLastNote(
          decision === 'approve'
            ? result.case.case.status === 'sent'
              ? 'Reply sent through Agentboxd.'
              : 'Decision saved. The case is updated.'
            : 'Case rejected. Nothing was sent.'
        );
        await sync();
      } catch (error) {
        if (error instanceof ApiError) setActionError({ message: error.message, issues: error.issues });
        else setActionError({ message: errorMessage(error) });
      } finally {
        setBusy(null);
      }
    },
    [detail, sync]
  );

  return (
    <div className={`view ${selectedId && isNarrow ? 'has-selection-mobile' : ''}`}>
      <header className="view-head">
        <div className="view-head-copy">
          <p className="eyebrow mono">Live inbox</p>
          <h1>Live inbox</h1>
          <p className="view-intro">
            A real email address wired to the same pipeline. New mail is fetched, checked, and drafted automatically. A
            reply goes out only after you approve it.
          </p>
        </div>
        <dl className="view-stats">
          <div>
            <dt className="mono">Processed today</dt>
            <dd>
              {processedToday}/{limits.live_process_per_day}
            </dd>
          </div>
          <div>
            <dt className="mono">Replies sent</dt>
            <dd>
              {sentToday}/{limits.live_sends_per_day}
            </dd>
          </div>
        </dl>
      </header>

      <section className="live-bar" aria-label="Live inbox details">
        <div className="live-address">
          <span className="live-label mono">Inbox address</span>
          <div className="address-row">
            <code className="inbox-address">{address}</code>
            <button type="button" className="btn btn-secondary btn-small" onClick={copyAddress}>
              {copyLabel === 'Copied' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              {copyLabel}
            </button>
          </div>
          <p className="field-hint">Send any email here. It is triaged on the next check, usually within 12 seconds.</p>
        </div>
        <div className="live-side">
          <div className="live-sync-row">
            <button type="button" className="btn btn-quiet btn-small" onClick={() => sync()} disabled={syncing}>
              <RefreshIcon size={15} />
              {syncing ? 'Checking inbox...' : 'Check now'}
            </button>
            <span className="live-sync-note mono" role="status">
              {lastSyncedAt
                ? `Last checked ${formatClock(lastSyncedAt)} · auto-checks every 12s`
                : 'Checking the inbox...'}
            </span>
          </div>
          <p className="field-hint">
            Public demo limits: {limits.live_process_per_day} messages processed per day, {limits.live_sends_per_day}{' '}
            approved replies sent per day. Money and cancellation tools only create finance tasks. Nothing moves
            automatically.
          </p>
        </div>
      </section>

      {lastNote ? (
        <p className="live-note" role="status">
          {lastNote}
        </p>
      ) : null}

      {!configured && loaded ? (
        <div className="notice notice-neutral" role="status">
          <div>
            <strong>Live inbox is not connected in this environment.</strong>
            <p>The sandbox desk still works. Connect an Agentboxd inbox key to turn on live sync.</p>
          </div>
        </div>
      ) : null}

      {capReached ? (
        <div className="notice notice-warn" role="status">
          <div>
            <strong>Daily processing cap reached.</strong>
            <p>
              {limits.live_process_per_day} live messages were handled today. New mail stays in the inbox until the
              counter resets tomorrow.
            </p>
          </div>
        </div>
      ) : null}

      {syncError ? (
        <div className="inline-error sync-error" role="alert">
          <span>{syncError}</span>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => sync()} disabled={syncing}>
            Try again
          </button>
        </div>
      ) : null}

      {!loaded ? (
        <LoadingPanel
          title="Checking the live inbox"
          body="Asking Agentboxd for new mail and loading the live queue."
        />
      ) : (
        <div className={`split-layout ${selectedId ? 'has-selection' : ''}`}>
          <aside className="queue-col" aria-label="Live queue">
            <div className="queue-col-head">
              <h2>Live queue</h2>
              <span className="queue-count mono">{cases.length} received</span>
            </div>
            <QueueList
              cases={cases}
              selectedId={selectedId}
              onSelect={selectCase}
              emptyTitle="No live mail yet"
              emptyBody="Send an email to the address above. The next check fetches it and triages it with the same agents as the sandbox."
            />
            <div className="sandbox-note">
              <p>How a live message moves:</p>
              <ol className="live-steps">
                <li>You send email to {address}.</li>
                <li>Agentboxd delivers it. Mailtrail triages it and drafts a reply.</li>
                <li>You review the trail and approve. Agentboxd sends the reply from this inbox.</li>
              </ol>
            </div>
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
                title="Loading live case"
                body="Reading the agent trail, tool calls, and policy checks."
              />
            ) : (
              <div className="empty-work">
                <strong>No live case selected.</strong>
                <p>
                  Send a message to <span className="mono">{address}</span>. When it arrives, it will show up in the
                  live queue with a draft and a full agent trail.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
