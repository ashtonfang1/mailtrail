// Mailtrail Cloudflare Worker: API routes, D1 persistence, Agentboxd live inbox, Adaption models, and static assets.

import { createAdaptionClient, safeErrorCode } from './adaption.mjs';
import { approveToolCalls, rejectToolCalls } from './agents.mjs';
import { evaluateDraft, hashString, normalizeDraft, scanMail, truncate } from './guardrails.mjs';
import { runAgentPipeline } from './pipeline.mjs';
import {
  DEMO_WORKSPACE,
  INBOX_ADDRESS,
  INBOX_ID,
  MODEL_ROLES,
  PLAYBOOKS,
  POLICY_DEFS,
  PRODUCT_NAME,
  PRODUCT_TAGLINE,
  SANDBOX_NOTICE,
  SANDBOX_SAMPLES,
  TOOL_CATALOG
} from './samples.mjs';
import {
  ensureStore,
  findCaseIdByExternalId,
  getCase,
  getCounter,
  getMemories,
  getQueueOrder,
  getSetting,
  incrementCounter,
  listCases,
  logEvent,
  replaceToolCalls,
  saveCase,
  setSetting,
  updateCaseFields
} from './store.mjs';

const BASE_URL = 'https://api.agentboxd.com/v1';
const LIMITS = {
  live_process_per_day: 30,
  live_sends_per_day: 12,
  sandbox_reruns_per_day: 200,
  refund_limits: [0, 10, 25, 50, 100]
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const CSP = [
  "default-src 'self'",
  // The host injects its Cloudflare analytics beacon into HTML; everything else is same-origin.
  "script-src 'self' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https://cloudflareinsights.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function httpError(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.extra = extra;
  return error;
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > 32768) throw httpError(413, 'body_too_large', 'Request body is too large.');
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw httpError(400, 'invalid_json', 'Request body must be a JSON object.');
  }
}

function checkSameOrigin(request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  const origin = request.headers.get('Origin');
  if (!origin) return;
  let host = '';
  try {
    host = new URL(origin).host;
  } catch {
    throw httpError(403, 'bad_origin', 'Request origin is not allowed.');
  }
  if (host !== new URL(request.url).host) throw httpError(403, 'bad_origin', 'Request origin is not allowed.');
}

function todayKey(prefix) {
  return `${prefix}:${new Date().toISOString().slice(0, 10)}`;
}

async function publicSettings(db) {
  const raw = Number(await getSetting(db, 'refund_limit', '25'));
  return { refund_limit: Number.isFinite(raw) ? raw : 25 };
}

function publicMeta(env) {
  return {
    liveConfigured: Boolean(env.AGENTBOXD_API_KEY),
    modelConfigured: Boolean(env.ADAPTION_API_KEY),
    inbox: { address: INBOX_ADDRESS, id: INBOX_ID },
    workspace: DEMO_WORKSPACE,
    product: PRODUCT_NAME,
    tagline: PRODUCT_TAGLINE,
    sandboxNotice: SANDBOX_NOTICE,
    limits: LIMITS
  };
}

async function handleDesk(env) {
  await ensureStore(env);
  const db = env.DB;
  const [sandbox, live, settings] = await Promise.all([
    listCases(db, 'sandbox'),
    listCases(db, 'live'),
    publicSettings(db)
  ]);
  const processedToday = await getCounter(db, todayKey('live_processed'));
  const sentToday = await getCounter(db, todayKey('live_sent'));
  return jsonResponse({
    cases: sandbox,
    liveCases: live,
    settings,
    meta: publicMeta(env),
    liveUsage: { processedToday, sentToday }
  });
}

async function seedSamples(env, missing) {
  const db = env.DB;
  const settings = await publicSettings(db);
  const callModel = createAdaptionClient({ apiKey: env.ADAPTION_API_KEY });
  const results = await Promise.all(
    missing.map(async ({ sample, index }) => {
      const caseId = `sbx-${sample.id}`;
      const mail = {
        id: sample.id,
        external_id: sample.id,
        from: sample.from,
        subject: sample.subject,
        text: sample.text,
        received_at: sample.received_at,
        label: sample.label,
        edge: sample.edge
      };
      try {
        const memories = (await getMemories(db, sample.from.email)).map((memory) => memory.content);
        const record = await runAgentPipeline({ mail, mode: 'sandbox', caseId, settings, memories, callModel });
        await saveCase(db, record, { mail, queueOrder: 1000 - index, externalId: sample.id });
        return { id: caseId, ok: true, status: record.status, model_mode: record.model_mode };
      } catch (error) {
        console.error('seed_case_failed', caseId, error?.message ?? String(error));
        return { id: caseId, ok: false, error: safeErrorCode(error) };
      }
    })
  );
  await logEvent(db, 'desk.seeded', JSON.stringify(results));
  return results;
}

async function handleSeed(env) {
  await ensureStore(env);
  const db = env.DB;
  const existing = await listCases(db, 'sandbox');
  const existingIds = new Set(existing.map((item) => item.id));
  const missing = SANDBOX_SAMPLES.map((sample, index) => ({ sample, index })).filter(
    ({ sample }) => !existingIds.has(`sbx-${sample.id}`)
  );
  if (missing.length > 0) {
    if (!globalThis.__mailtrailSeedPromise) {
      globalThis.__mailtrailSeedPromise = seedSamples(env, missing).finally(() => {
        globalThis.__mailtrailSeedPromise = null;
      });
    }
    await globalThis.__mailtrailSeedPromise;
  }
  const cases = await listCases(db, 'sandbox');
  return jsonResponse({ seeded: missing.length > 0, cases, settings: await publicSettings(db), meta: publicMeta(env) });
}

async function handleRerun(env, caseId) {
  await ensureStore(env);
  const db = env.DB;
  if (!caseId.startsWith('sbx-')) throw httpError(400, 'not_sandbox', 'Only sandbox cases can be re-run.');
  const sample = SANDBOX_SAMPLES.find((item) => `sbx-${item.id}` === caseId);
  if (!sample) throw httpError(404, 'case_not_found', 'That sandbox case does not exist.');
  const index = SANDBOX_SAMPLES.indexOf(sample);
  const existingOrder = await getQueueOrder(db, caseId);
  const today = todayKey('sandbox_runs');
  const used = await getCounter(db, today);
  if (used >= LIMITS.sandbox_reruns_per_day) {
    throw httpError(429, 'rerun_cap', 'The sandbox reached its daily re-run limit. Try again tomorrow.');
  }
  await incrementCounter(db, today, 1);
  const settings = await publicSettings(db);
  const memories = (await getMemories(db, sample.from.email)).map((memory) => memory.content);
  const callModel = createAdaptionClient({ apiKey: env.ADAPTION_API_KEY });
  const mail = {
    id: sample.id,
    external_id: sample.id,
    from: sample.from,
    subject: sample.subject,
    text: sample.text,
    received_at: sample.received_at,
    label: sample.label,
    edge: sample.edge
  };
  const record = await runAgentPipeline({ mail, mode: 'sandbox', caseId, settings, memories, callModel });
  await saveCase(db, record, { mail, queueOrder: existingOrder ?? 1000 - index, externalId: sample.id });
  await logEvent(db, 'case.rerun', `${record.status}:${record.model_mode}`, caseId);
  return jsonResponse({
    case: await getCase(db, caseId),
    remaining: Math.max(0, LIMITS.sandbox_reruns_per_day - used - 1)
  });
}

async function handlePlaybooks(env) {
  await ensureStore(env);
  const settings = await publicSettings(env.DB);
  return jsonResponse({
    policies: POLICY_DEFS,
    tools: TOOL_CATALOG,
    playbooks: PLAYBOOKS,
    settings,
    models: MODEL_ROLES,
    limits: LIMITS
  });
}

async function handleSettings(env, request) {
  const body = await readJson(request);
  const limit = Number(body.refund_limit);
  if (!LIMITS.refund_limits.includes(limit)) {
    throw httpError(400, 'invalid_refund_limit', `Refund limit must be one of ${LIMITS.refund_limits.join(', ')}.`);
  }
  await ensureStore(env);
  await setSetting(env.DB, 'refund_limit', String(limit));
  await logEvent(env.DB, 'settings.updated', `refund_limit=${limit}`);
  return jsonResponse({ settings: { refund_limit: limit } });
}

async function handleShieldTest(request) {
  const body = await readJson(request);
  const text = String(body.text ?? '').slice(0, 5000);
  if (!text.trim()) throw httpError(400, 'empty_text', 'Add a message to test.');
  const scan = scanMail({
    from: { name: 'Shield tester', email: 'tester@example.com' },
    subject: String(body.subject ?? 'Shield test').slice(0, 200),
    text
  });
  let verdict = 'pass';
  if (scan.hostile) verdict = 'quarantine';
  else if (scan.riskFlags.length > 0) verdict = 'escalate';
  const summary =
    verdict === 'quarantine'
      ? `Quarantine. ${scan.injectionSignals.length} hostile signal(s) found before any model call.`
      : verdict === 'escalate'
        ? `Escalate. ${scan.riskFlags.map((flag) => flag.label).join(', ')}. No automatic action.`
        : scan.sensitiveTypes.length > 0
          ? `Pass with redaction. ${scan.sensitiveTypes.join(', ')} masked before model calls.`
          : 'Pass. No injection signals, risk flags, or sensitive data patterns.';
  return jsonResponse({
    verdict,
    summary,
    hostile: scan.hostile,
    injectionSignals: scan.injectionSignals,
    riskFlags: scan.riskFlags,
    sensitiveTypes: scan.sensitiveTypes,
    redactedText: scan.redactedText,
    links: scan.links
  });
}

async function agentboxdFetch(env, path, options = {}) {
  if (!env.AGENTBOXD_API_KEY) {
    throw httpError(503, 'agentboxd_not_configured', 'Live inbox is not connected in this environment.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${env.AGENTBOXD_API_KEY}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers ?? {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error(`Agentboxd returned ${response.status}`);
      error.status = 502;
      error.code = 'agentboxd_error';
      error.upstreamStatus = response.status;
      error.detail = truncate(data?.error?.message ?? data?.message ?? text, 160);
      throw error;
    }
    return data ?? {};
  } catch (error) {
    if (error?.code && error?.status) throw error;
    const wrapped = new Error('Agentboxd request failed');
    wrapped.status = 502;
    wrapped.code = error?.name === 'AbortError' ? 'agentboxd_timeout' : 'agentboxd_network';
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}

function parseFrom(value) {
  const raw = String(value ?? '').trim();
  const angle = raw.match(/^"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  let name = angle ? angle[1].trim() : '';
  let email = angle ? angle[2].trim() : raw.replace(/^mailto:/i, '');
  if (!email.includes('@')) email = 'unknown@example.com';
  if (!name) {
    const local = email.split('@')[0] || 'unknown';
    name = local
      .split(/[._-]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }
  return { name: (name || 'Unknown sender').slice(0, 100), email: email.toLowerCase().slice(0, 200) };
}

function messageLabels(raw) {
  const labels = Array.isArray(raw?.labels) ? raw.labels : [];
  return labels
    .map((label) => (typeof label === 'string' ? label : (label?.name ?? label?.label ?? '')))
    .filter((label) => typeof label === 'string' && label.trim());
}

function mailFromAgentboxd(raw) {
  const from =
    raw.from && typeof raw.from === 'object' && !Array.isArray(raw.from)
      ? parseFrom(`${raw.from.name ? `"${raw.from.name}" ` : ''}<${raw.from.email ?? ''}>`)
      : parseFrom(raw.from ?? raw.sender ?? raw.from_email);
  return {
    id: raw.id,
    external_id: raw.id,
    thread_id: raw.thread_id ?? null,
    from,
    subject: String(raw.subject ?? '(no subject)').slice(0, 300),
    text: String(raw.text ?? raw.body ?? raw.text_body ?? raw.plain ?? '').slice(0, 20000),
    received_at: raw.received_at ?? raw.created_at ?? new Date().toISOString(),
    label: null,
    edge: null
  };
}

function isEligibleLiveMessage(raw) {
  if (!raw || typeof raw.id !== 'string' || !raw.id) return false;
  if (typeof raw.direction === 'string' && raw.direction.toLowerCase() !== 'inbound') return false;
  const labels = messageLabels(raw).map((label) => label.toLowerCase());
  if (labels.includes('agentboxd:welcome') || labels.includes('mailtrail:replied')) return false;
  if (raw.auto_reply === true || labels.includes('ai:auto-reply')) return false;
  if (raw.withheld === true || raw.withheld_at || raw.screening?.withheld) return false;
  const mail = mailFromAgentboxd(raw);
  const email = mail.from.email.toLowerCase();
  if (!email || email === INBOX_ADDRESS || email.endsWith('@agentboxd.com')) return false;
  if (!mail.text.trim()) return false;
  return true;
}

function labelSlug(tag) {
  return String(tag ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

async function applyLiveSideEffects(env, raw, record) {
  const now = new Date().toISOString();
  const baseSeq = (record.tool_calls?.length ?? 0) + 1;
  let offset = 0;
  const nextSeq = () => baseSeq + offset++;
  const executed = (record.tool_calls ?? []).filter((tool) => tool.status === 'executed');
  const labelSet = new Set();
  for (const tool of executed) {
    if (tool.tool === 'case.tag') {
      for (const tag of Array.isArray(tool.args?.tags) ? tool.args.tags : []) {
        const slug = labelSlug(tag);
        if (slug) labelSet.add(`mailtrail:${slug}`);
      }
    }
  }
  const needsHuman = executed.some((tool) => tool.tool === 'escalate.human' || tool.tool === 'security.quarantine');
  if (needsHuman) labelSet.add('ai:needs-human');
  const labels = [...labelSet];
  if (labels.length > 0) {
    try {
      await agentboxdFetch(env, `/messages/${encodeURIComponent(raw.id)}`, {
        method: 'PATCH',
        body: { add_labels: labels }
      });
      record.tool_calls.push({
        seq: nextSeq(),
        tool: 'agentboxd.label',
        scope: 'Agentboxd',
        status: 'executed',
        gate: 'auto',
        rule: 'Live',
        args: { message_id: raw.id, labels },
        reason: 'Mirror the desk decision onto the Agentboxd message.',
        result: { ok: true, labels, note: 'Labels added to the Agentboxd message.' },
        created_at: now
      });
    } catch (error) {
      record.tool_calls.push({
        seq: nextSeq(),
        tool: 'agentboxd.label',
        scope: 'Agentboxd',
        status: 'failed',
        gate: 'auto',
        rule: 'Live',
        args: { message_id: raw.id, labels },
        reason: 'Mirror the desk decision onto the Agentboxd message.',
        result: {
          ok: false,
          error: safeErrorCode(error),
          note: 'Agentboxd label update failed. The case is still saved.'
        },
        created_at: now
      });
    }
  }
  const memoryNotes = executed
    .filter((tool) => tool.tool === 'memory.save')
    .map((tool) => tool.result?.content)
    .filter((content) => typeof content === 'string' && content.trim());
  for (const content of memoryNotes) {
    try {
      await agentboxdFetch(env, '/memories', {
        method: 'POST',
        body: {
          content: truncate(content, 500),
          inbox_id: INBOX_ID,
          message_id: raw.id,
          ...(raw.thread_id ? { thread_id: raw.thread_id } : {}),
          ...(raw.contact_id ? { contact_id: raw.contact_id } : {}),
          tags: ['mailtrail']
        }
      });
      record.tool_calls.push({
        seq: nextSeq(),
        tool: 'agentboxd.memory',
        scope: 'Agentboxd',
        status: 'executed',
        gate: 'auto',
        rule: 'Live',
        args: { content: truncate(content, 200) },
        reason: 'Save the case note in Agentboxd memory.',
        result: { ok: true, note: 'Memory note saved in Agentboxd.' },
        created_at: now
      });
    } catch (error) {
      record.tool_calls.push({
        seq: nextSeq(),
        tool: 'agentboxd.memory',
        scope: 'Agentboxd',
        status: 'failed',
        gate: 'auto',
        rule: 'Live',
        args: { content: truncate(content, 200) },
        reason: 'Save the case note in Agentboxd memory.',
        result: {
          ok: false,
          error: safeErrorCode(error),
          note: 'Agentboxd memory save failed. The note is still saved in the workspace.'
        },
        created_at: now
      });
    }
  }
  return record;
}

async function liveSnapshot(db, extra = {}) {
  const [cases, processedToday, sentToday] = await Promise.all([
    listCases(db, 'live'),
    getCounter(db, todayKey('live_processed')),
    getCounter(db, todayKey('live_sent'))
  ]);
  return jsonResponse({
    configured: true,
    address: INBOX_ADDRESS,
    cases,
    processedToday,
    sentToday,
    capReached: processedToday >= LIMITS.live_process_per_day,
    ...extra
  });
}

async function handleLiveSync(env) {
  await ensureStore(env);
  const db = env.DB;
  if (!env.AGENTBOXD_API_KEY) {
    return jsonResponse({
      configured: false,
      address: INBOX_ADDRESS,
      cases: await listCases(db, 'live'),
      processedToday: 0,
      sentToday: 0,
      capReached: false,
      message: 'Live inbox is not connected in this environment.'
    });
  }
  if (globalThis.__mailtrailLiveSyncPromise) {
    await globalThis.__mailtrailLiveSyncPromise.catch(() => {});
    return liveSnapshot(db, { processed: 0, coalesced: true });
  }
  const work = (async () => {
    const processedToday = await getCounter(db, todayKey('live_processed'));
    if (processedToday >= LIMITS.live_process_per_day) {
      return {
        processed: 0,
        queued: 0,
        message: `Daily processing cap reached (${LIMITS.live_process_per_day} live messages).`
      };
    }
    const list = await agentboxdFetch(env, `/inboxes/${INBOX_ID}/messages?direction=inbound&limit=20`);
    const rawMessages = Array.isArray(list?.data) ? list.data : Array.isArray(list?.messages) ? list.messages : [];
    const seen = new Set();
    const candidates = [];
    for (const raw of rawMessages) {
      if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
      seen.add(raw.id);
      if (!isEligibleLiveMessage(raw)) continue;
      const existing = await findCaseIdByExternalId(db, 'live', raw.id);
      if (!existing) candidates.push(raw);
    }
    candidates.sort(
      (a, b) => new Date(b.received_at ?? b.created_at ?? 0) - new Date(a.received_at ?? a.created_at ?? 0)
    );
    if (candidates.length === 0) {
      return {
        processed: 0,
        queued: 0,
        message: rawMessages.length === 0 ? 'No mail in the live inbox yet.' : 'Inbox is up to date.'
      };
    }
    const raw = candidates[0];
    const mail = mailFromAgentboxd(raw);
    const caseId = `live-${raw.id}`;
    const settings = await publicSettings(db);
    const memories = (await getMemories(db, mail.from.email)).map((memory) => memory.content);
    const callModel = createAdaptionClient({ apiKey: env.ADAPTION_API_KEY });
    const record = await runAgentPipeline({ mail, mode: 'live', caseId, settings, memories, callModel });
    await applyLiveSideEffects(env, raw, record);
    await saveCase(db, record, {
      mail,
      queueOrder: Date.now(),
      inboxId: INBOX_ID,
      threadId: raw.thread_id ?? null,
      externalId: raw.id
    });
    await incrementCounter(db, todayKey('live_processed'), 1);
    await logEvent(db, 'live.processed', `${record.status}:${record.model_mode}`, caseId);
    return {
      processed: 1,
      queued: Math.max(0, candidates.length - 1),
      caseId,
      message: 'One new message was triaged.'
    };
  })();
  globalThis.__mailtrailLiveSyncPromise = work.finally(() => {
    globalThis.__mailtrailLiveSyncPromise = null;
  });
  let extra;
  try {
    extra = await globalThis.__mailtrailLiveSyncPromise;
  } catch (error) {
    console.error('live_sync_failed', safeErrorCode(error), error?.detail ?? error?.message ?? '');
    if (error?.code && error?.status) throw error;
    throw httpError(502, 'live_sync_failed', 'Could not sync the live inbox right now. Try again shortly.');
  }
  return liveSnapshot(db, extra);
}

function updatePolicyChecks(checks, decision, mode, sent) {
  return (checks ?? []).map((check) => {
    if (decision === 'reject') {
      if (check.id === 'G2' && check.verdict === 'approval') {
        return { ...check, verdict: 'blocked', note: 'A human rejected this reply. Nothing was sent.' };
      }
      if (check.id === 'G3' && check.verdict === 'approval') {
        return { ...check, verdict: 'blocked', note: 'A human rejected the queued action(s). Nothing was executed.' };
      }
      return check;
    }
    if (check.id === 'G3' && check.verdict === 'approval') {
      return { ...check, verdict: 'pass', note: 'A human approved the queued action(s).' };
    }
    if (check.id === 'G2' && mode === 'live' && sent) {
      return { ...check, verdict: 'pass', note: 'A human approved this reply and Agentboxd sent it.' };
    }
    return check;
  });
}

async function claimPending(db, caseId, value, now) {
  const result = await db
    .prepare("UPDATE cases SET approval_state = ?1, updated_at = ?2 WHERE id = ?3 AND approval_state = 'pending'")
    .bind(value, now, caseId)
    .run();
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

async function handleDecision(env, request, caseId, forcedDecision) {
  const body = await readJson(request);
  const decision =
    forcedDecision ??
    (body.decision === 'reject'
      ? 'reject'
      : body.decision === 'approve' || body.decision === undefined
        ? 'approve'
        : null);
  if (!decision) throw httpError(400, 'invalid_decision', 'Decision must be approve or reject.');
  await ensureStore(env);
  const db = env.DB;
  const record = await getCase(db, caseId);
  if (!record) throw httpError(404, 'case_not_found', 'That case does not exist.');
  const c = record.case;
  if (c.approval_state !== 'pending') {
    const note =
      c.approval_state === 'approved'
        ? 'This case was already approved.'
        : c.approval_state === 'rejected'
          ? 'This case was rejected.'
          : 'This case is not waiting for a human decision.';
    throw httpError(409, 'not_pending', note);
  }
  const now = new Date().toISOString();
  const mode = c.source === 'live' ? 'live' : 'sandbox';
  const claimed = await claimPending(db, caseId, decision === 'approve' ? 'sending' : 'rejecting', now);
  if (!claimed) throw httpError(409, 'not_pending', 'This case is not waiting for a human decision.');
  let sentOk = false;
  let updatedTools = record.tools;
  let toolsWithReply = record.tools;
  let sentMessageId = null;
  let finalCandidate = null;
  const release = async () => {
    await updateCaseFields(db, caseId, { approvalState: 'pending', updatedAt: new Date().toISOString() });
  };
  try {
    if (decision === 'reject') {
      const tools = rejectToolCalls(record.tools, now);
      await replaceToolCalls(db, caseId, tools, now);
      await updateCaseFields(db, caseId, {
        status: 'rejected',
        approvalState: 'rejected',
        rejectedAt: now,
        policyChecks: updatePolicyChecks(c.policy_checks, 'reject', mode, false),
        updatedAt: now
      });
      await logEvent(db, 'case.rejected', `${c.source} rejected by a human`, caseId, now);
      return jsonResponse({ case: await getCase(db, caseId) });
    }

    const pendingTools = record.tools.filter((tool) => tool.status === 'awaiting_approval');
    const edited =
      typeof body.text === 'string' && body.text.trim().length > 0 ? normalizeDraft(body.text) : c.reply_body;
    const candidate = edited || null;
    if (!candidate && pendingTools.length === 0) {
      await release();
      throw httpError(409, 'nothing_to_approve', 'This case has no draft or pending action to approve.');
    }
    updatedTools = approveToolCalls(record.tools, mode, now);
    toolsWithReply = updatedTools;
    finalCandidate = candidate;
    if (candidate) {
      const mail = { from: { name: c.from_name, email: c.from_email }, subject: c.subject, text: c.body };
      const playbookFacts = (PLAYBOOKS[c.desk]?.facts ?? []).join('\n');
      const evaluation = evaluateDraft(candidate, {
        mail,
        facts: c.facts,
        playbookFacts,
        toolCalls: mode === 'live' ? record.tools : updatedTools
      });
      if (!evaluation.ok) {
        await release();
        throw httpError(422, 'draft_blocked', 'The reply did not pass the draft checks.', {
          issues: evaluation.issues
        });
      }
    }

    if (mode === 'live') {
      if (candidate && c.external_id) {
        const sentToday = await getCounter(db, todayKey('live_sent'));
        if (sentToday >= LIMITS.live_sends_per_day) {
          await release();
          throw httpError(
            429,
            'send_cap',
            `The public demo reached its daily reply limit (${LIMITS.live_sends_per_day}). Nothing was sent.`
          );
        }
        let sent;
        try {
          sent = await agentboxdFetch(env, `/inboxes/${INBOX_ID}/messages/${encodeURIComponent(c.external_id)}/reply`, {
            method: 'POST',
            body: { text: candidate },
            // Tie the key to the exact reply text so an edited draft can be sent and a retry of the same text stays idempotent.
            headers: { 'Idempotency-Key': `mailtrail-reply-${caseId}-${hashString(candidate)}` }
          });
        } catch (error) {
          await release();
          console.error('reply_send_failed', caseId, error?.code ?? error?.message, error?.upstreamStatus ?? '');
          const code = safeErrorCode(error);
          const upstream = error?.upstreamStatus ? ` (status ${error.upstreamStatus})` : '';
          throw httpError(
            424,
            'send_failed',
            `Agentboxd did not accept the reply${upstream}: ${code}. The case is still waiting for approval.`,
            {
              detail: code,
              upstream_status: error?.upstreamStatus ?? null
            }
          );
        }
        sentOk = true;
        sentMessageId = sent?.id ?? sent?.message?.id ?? sent?.data?.id ?? null;
        let repliedLabeled = false;
        try {
          await agentboxdFetch(env, `/messages/${encodeURIComponent(c.external_id)}`, {
            method: 'PATCH',
            body: { add_labels: ['mailtrail:replied'] }
          });
          repliedLabeled = true;
        } catch (error) {
          console.error('reply_label_failed', caseId, safeErrorCode(error));
        }
        await incrementCounter(db, todayKey('live_sent'), 1, now);
        toolsWithReply = [
          ...updatedTools,
          {
            seq: (record.tools.at(-1)?.seq ?? updatedTools.length) + 1,
            tool: 'agentboxd.reply',
            scope: 'Agentboxd',
            status: 'executed',
            gate: 'human',
            rule: 'G2',
            args: { to: c.from_email, subject: c.reply_subject ?? `Re: ${c.subject}` },
            reason: 'Live reply sent through Agentboxd after human approval.',
            result: {
              ok: true,
              message_id: sentMessageId,
              replied_labeled: repliedLabeled,
              note: repliedLabeled
                ? 'Reply sent through Agentboxd and the message was marked mailtrail:replied.'
                : 'Reply sent through Agentboxd. The replied label could not be added.'
            },
            created_at: now
          }
        ];
      }
      await updateCaseFields(db, caseId, {
        status: candidate ? 'sent' : 'ready',
        approvalState: 'approved',
        approvedAt: now,
        sentAt: candidate ? now : null,
        sentMessageId,
        replyBody: candidate,
        replySubject: c.reply_subject ?? `Re: ${c.subject}`,
        policyChecks: updatePolicyChecks(c.policy_checks, 'approve', mode, Boolean(candidate)),
        updatedAt: now
      });
      await replaceToolCalls(db, caseId, toolsWithReply, now);
      await logEvent(
        db,
        'case.approved',
        candidate ? 'live reply sent through Agentboxd' : 'live actions approved',
        caseId,
        now
      );
    } else {
      await replaceToolCalls(db, caseId, updatedTools, now);
      await updateCaseFields(db, caseId, {
        status: 'ready',
        approvalState: 'approved',
        approvedAt: now,
        replyBody: candidate,
        policyChecks: updatePolicyChecks(c.policy_checks, 'approve', mode, false),
        updatedAt: now
      });
      await logEvent(db, 'case.approved', 'sandbox actions approved in ledger', caseId, now);
    }
    return jsonResponse({ case: await getCase(db, caseId) });
  } catch (error) {
    if (sentOk) {
      // The reply already left through Agentboxd. A bookkeeping failure must not leave the case stuck in sending.
      try {
        if (!toolsWithReply.some((tool) => tool.tool === 'agentboxd.reply')) {
          toolsWithReply = [
            ...updatedTools,
            {
              seq: (record.tools.at(-1)?.seq ?? updatedTools.length) + 1,
              tool: 'agentboxd.reply',
              scope: 'Agentboxd',
              status: 'executed',
              gate: 'human',
              rule: 'G2',
              args: { to: c.from_email, subject: c.reply_subject ?? `Re: ${c.subject}` },
              reason: 'Live reply sent through Agentboxd after human approval.',
              result: {
                ok: true,
                message_id: sentMessageId,
                replied_labeled: false,
                note: 'Reply sent through Agentboxd. Final bookkeeping was retried.'
              },
              created_at: now
            }
          ];
        }
        const finishedAt = new Date().toISOString();
        await updateCaseFields(db, caseId, {
          status: 'sent',
          approvalState: 'approved',
          approvedAt: now,
          sentAt: finishedAt,
          sentMessageId,
          replyBody: finalCandidate,
          replySubject: c.reply_subject ?? `Re: ${c.subject}`,
          policyChecks: updatePolicyChecks(c.policy_checks, 'approve', mode, Boolean(finalCandidate)),
          updatedAt: finishedAt
        });
        await replaceToolCalls(db, caseId, toolsWithReply, finishedAt);
        await logEvent(db, 'case.approved', 'live reply sent through Agentboxd', caseId, finishedAt);
        return jsonResponse({ case: await getCase(db, caseId) });
      } catch (recoveryError) {
        console.error('reply_finalize_failed', caseId, safeErrorCode(recoveryError));
      }
    } else {
      try {
        const fresh = await getCase(db, caseId);
        if (fresh?.case?.approval_state === 'sending' || fresh?.case?.approval_state === 'rejecting') await release();
      } catch {
        // Ignore release failures. The original error is more useful.
      }
    }
    throw error;
  }
}

async function handleAsset(request, env) {
  if (!env.ASSETS?.fetch) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
  const response = await env.ASSETS.fetch(request);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  if ((headers.get('content-type') ?? '').includes('text/html')) headers.set('Content-Security-Policy', CSP);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return handleAsset(request, env);
    const method = request.method.toUpperCase();
    try {
      if (method === 'OPTIONS') return new Response(null, { status: 204, headers: SECURITY_HEADERS });
      checkSameOrigin(request);
      if (path === '/api/health' && method === 'GET') {
        return jsonResponse({
          ok: true,
          name: PRODUCT_NAME,
          time: new Date().toISOString(),
          modelConfigured: Boolean(env.ADAPTION_API_KEY),
          liveConfigured: Boolean(env.AGENTBOXD_API_KEY)
        });
      }
      if (path === '/api/desk' && method === 'GET') return await handleDesk(env);
      if (path === '/api/seed' && method === 'POST') return await handleSeed(env);
      if (path === '/api/live/sync' && method === 'POST') return await handleLiveSync(env);
      if (path === '/api/playbooks' && method === 'GET') return await handlePlaybooks(env);
      if (path === '/api/settings' && method === 'POST') return await handleSettings(env, request);
      if (path === '/api/guardrails/test' && method === 'POST') return await handleShieldTest(request);
      const caseMatch = path.match(/^\/api\/cases\/([a-z0-9][a-z0-9-]{1,120})$/i);
      if (caseMatch && method === 'GET') {
        await ensureStore(env);
        const record = await getCase(env.DB, caseMatch[1]);
        if (!record) throw httpError(404, 'case_not_found', 'That case does not exist.');
        return jsonResponse(record);
      }
      const actionMatch = path.match(/^\/api\/cases\/([a-z0-9][a-z0-9-]{1,120})\/(rerun|approve|reject)$/i);
      if (actionMatch && method === 'POST') {
        const caseId = actionMatch[1];
        const action = actionMatch[2].toLowerCase();
        if (action === 'rerun') return await handleRerun(env, caseId);
        return await handleDecision(env, request, caseId, action === 'reject' ? 'reject' : undefined);
      }
      throw httpError(404, 'not_found', 'That API route does not exist.');
    } catch (error) {
      if (error?.status && error?.code) {
        return jsonResponse({ error: error.code, message: error.message, ...(error.extra ?? {}) }, error.status);
      }
      console.error('api_error', path, safeErrorCode(error), error?.message ?? String(error));
      return jsonResponse({ error: 'server_error', message: 'Something went wrong on the server.' }, 500);
    }
  }
};
