// D1 schema, migrations, and queries for Mailtrail. All SQL uses bound parameters.

import { hashString } from './guardrails.mjs';
import { SEED_MEMORIES } from './samples.mjs';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    external_id TEXT,
    inbox_id TEXT,
    thread_id TEXT,
    from_name TEXT NOT NULL,
    from_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    label TEXT,
    edge TEXT,
    received_at TEXT,
    status TEXT NOT NULL,
    risk TEXT NOT NULL,
    intent TEXT NOT NULL,
    desk TEXT NOT NULL,
    urgency INTEGER NOT NULL,
    sentiment TEXT,
    summary TEXT,
    confidence REAL,
    route_reason TEXT,
    facts_json TEXT,
    facts_repaired_json TEXT,
    reply_subject TEXT,
    reply_body TEXT,
    draft_revision INTEGER NOT NULL DEFAULT 0,
    approval_state TEXT NOT NULL DEFAULT 'none',
    approved_at TEXT,
    rejected_at TEXT,
    sent_at TEXT,
    sent_message_id TEXT,
    model_mode TEXT NOT NULL,
    escalation_reason TEXT,
    risk_flags_json TEXT,
    injection_signals_json TEXT,
    sensitive_types_json TEXT,
    policy_checks_json TEXT,
    memory_notes_json TEXT,
    final_issues_json TEXT,
    gate_summary TEXT,
    latency_ms INTEGER DEFAULT 0,
    tokens_in INTEGER DEFAULT 0,
    tokens_out INTEGER DEFAULT 0,
    cost_usd REAL DEFAULT 0,
    queue_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_cases_source_queue ON cases(source, queue_order DESC, created_at DESC)',
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cases_external ON cases(source, external_id) WHERE external_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS steps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    case_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    agent_key TEXT NOT NULL,
    agent TEXT NOT NULL,
    role TEXT NOT NULL,
    model TEXT,
    status TEXT NOT NULL,
    title TEXT,
    summary TEXT,
    output_json TEXT,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    error_code TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_steps_case ON steps(case_id, seq)',
  `CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    case_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    tool TEXT NOT NULL,
    scope TEXT,
    status TEXT NOT NULL,
    gate TEXT,
    rule TEXT,
    args_json TEXT,
    result_json TEXT,
    reason TEXT,
    approved_at TEXT,
    rejected_at TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_tools_case ON tool_calls(case_id, seq)',
  `CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    contact TEXT NOT NULL,
    content TEXT NOT NULL,
    source_case_id TEXT,
    source TEXT NOT NULL DEFAULT 'sandbox',
    created_at TEXT NOT NULL,
    UNIQUE(contact, content)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_memories_contact ON memories(contact, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS counters (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    case_id TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  )`
];

const CASE_FIELD_TO_COLUMN = {
  status: 'status',
  risk: 'risk',
  approvalState: 'approval_state',
  approvedAt: 'approved_at',
  rejectedAt: 'rejected_at',
  sentAt: 'sent_at',
  sentMessageId: 'sent_message_id',
  replyBody: 'reply_body',
  replySubject: 'reply_subject',
  escalationReason: 'escalation_reason',
  policyChecks: 'policy_checks_json',
  updatedAt: 'updated_at'
};

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function init(db) {
  const statements = SCHEMA.map((sql) => db.prepare(sql));
  await db.batch(statements);
  const now = new Date().toISOString();
  const seeds = [
    db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('refund_limit', '25', ?1)").bind(now),
    ...SEED_MEMORIES.map((memory) =>
      db
        .prepare(
          'INSERT OR IGNORE INTO memories (id, contact, content, source_case_id, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
        )
        .bind(
          `seed-${hashString(`${memory.contact}:${memory.content}`).toString(36)}`,
          memory.contact.toLowerCase(),
          memory.content,
          null,
          'sandbox',
          now
        )
    )
  ];
  await db.batch(seeds);
}

export async function ensureStore(env) {
  if (!env?.DB) {
    const error = new Error('D1 binding DB is missing.');
    error.code = 'db_missing';
    throw error;
  }
  if (!globalThis.__mailtrailStorePromise) {
    globalThis.__mailtrailStorePromise = init(env.DB).catch((error) => {
      globalThis.__mailtrailStorePromise = null;
      throw error;
    });
  }
  return globalThis.__mailtrailStorePromise;
}

function rowToSummary(row) {
  return {
    id: row.id,
    source: row.source,
    external_id: row.external_id ?? null,
    from_name: row.from_name,
    from_email: row.from_email,
    subject: row.subject,
    body_preview: row.body_preview ?? '',
    reply_preview: row.reply_preview ?? '',
    label: row.label ?? null,
    edge: row.edge ?? null,
    received_at: row.received_at,
    status: row.status,
    risk: row.risk,
    intent: row.intent,
    desk: row.desk,
    urgency: row.urgency,
    sentiment: row.sentiment,
    summary: row.summary,
    approval_state: row.approval_state,
    model_mode: row.model_mode,
    sent_at: row.sent_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function rowToCase(row) {
  if (!row) return null;
  return {
    id: row.id,
    source: row.source,
    external_id: row.external_id ?? null,
    inbox_id: row.inbox_id ?? null,
    thread_id: row.thread_id ?? null,
    from_name: row.from_name,
    from_email: row.from_email,
    subject: row.subject,
    body: row.body,
    label: row.label ?? null,
    edge: row.edge ?? null,
    received_at: row.received_at,
    status: row.status,
    risk: row.risk,
    intent: row.intent,
    desk: row.desk,
    urgency: row.urgency,
    sentiment: row.sentiment,
    summary: row.summary,
    confidence: row.confidence,
    route_reason: row.route_reason,
    facts: parseJson(row.facts_json, {}),
    facts_repaired: parseJson(row.facts_repaired_json, []),
    reply_subject: row.reply_subject ?? null,
    reply_body: row.reply_body ?? null,
    draft_revision: row.draft_revision ?? 0,
    approval_state: row.approval_state,
    approved_at: row.approved_at ?? null,
    rejected_at: row.rejected_at ?? null,
    sent_at: row.sent_at ?? null,
    sent_message_id: row.sent_message_id ?? null,
    model_mode: row.model_mode,
    escalation_reason: row.escalation_reason ?? null,
    risk_flags: parseJson(row.risk_flags_json, []),
    injection_signals: parseJson(row.injection_signals_json, []),
    sensitive_types: parseJson(row.sensitive_types_json, []),
    policy_checks: parseJson(row.policy_checks_json, []),
    memory_notes: parseJson(row.memory_notes_json, []),
    final_issues: parseJson(row.final_issues_json, []),
    gate_summary: row.gate_summary ?? null,
    latency_ms: row.latency_ms ?? 0,
    tokens_in: row.tokens_in ?? 0,
    tokens_out: row.tokens_out ?? 0,
    cost_usd: row.cost_usd ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function rowToStep(row) {
  return {
    id: row.id,
    case_id: row.case_id,
    seq: row.seq,
    agent_key: row.agent_key,
    agent: row.agent,
    role: row.role,
    model: row.model ?? null,
    status: row.status,
    title: row.title,
    summary: row.summary,
    output: parseJson(row.output_json, null),
    latency_ms: row.latency_ms ?? 0,
    tokens_in: row.tokens_in ?? 0,
    tokens_out: row.tokens_out ?? 0,
    cost_usd: row.cost_usd ?? 0,
    error_code: row.error_code ?? null,
    created_at: row.created_at
  };
}

function rowToTool(row) {
  return {
    id: row.id,
    case_id: row.case_id,
    seq: row.seq,
    tool: row.tool,
    scope: row.scope ?? 'Workspace',
    status: row.status,
    gate: row.gate,
    rule: row.rule,
    args: parseJson(row.args_json, {}),
    result: parseJson(row.result_json, null),
    reason: row.reason ?? '',
    approved_at: row.approved_at ?? null,
    rejected_at: row.rejected_at ?? null,
    created_at: row.created_at
  };
}

export async function listCases(db, source) {
  const result = await db
    .prepare(
      `SELECT id, source, external_id, from_name, from_email, subject, substr(body, 1, 180) AS body_preview,
              substr(COALESCE(reply_body, ''), 1, 180) AS reply_preview, label, edge, received_at, status, risk,
              intent, desk, urgency, sentiment, summary, approval_state, model_mode, sent_at, created_at, updated_at
       FROM cases WHERE source = ?1
       ORDER BY queue_order DESC, created_at DESC
       LIMIT 100`
    )
    .bind(source)
    .all();
  return (result.results ?? []).map(rowToSummary);
}

export async function getCase(db, id) {
  const [caseRow, stepRows, toolRows] = await Promise.all([
    db.prepare('SELECT * FROM cases WHERE id = ?1').bind(id).first(),
    db.prepare('SELECT * FROM steps WHERE case_id = ?1 ORDER BY seq ASC, id ASC').bind(id).all(),
    db.prepare('SELECT * FROM tool_calls WHERE case_id = ?1 ORDER BY seq ASC, id ASC').bind(id).all()
  ]);
  if (!caseRow) return null;
  return {
    case: rowToCase(caseRow),
    steps: (stepRows.results ?? []).map(rowToStep),
    tools: (toolRows.results ?? []).map(rowToTool)
  };
}

export async function findCaseIdByExternalId(db, source, externalId) {
  const row = await db
    .prepare('SELECT id FROM cases WHERE source = ?1 AND external_id = ?2 LIMIT 1')
    .bind(source, externalId)
    .first();
  return row?.id ?? null;
}

export async function getQueueOrder(db, id) {
  const row = await db.prepare('SELECT queue_order FROM cases WHERE id = ?1').bind(id).first();
  return row?.queue_order ?? null;
}

export async function saveCase(db, record, meta = {}) {
  const mail = meta.mail ?? {};
  const now = record.updated_at ?? new Date().toISOString();
  const queueOrder = Number.isFinite(Number(meta.queueOrder)) ? Number(meta.queueOrder) : Date.now();
  const caseStatement = db
    .prepare(
      `INSERT INTO cases (
        id, source, external_id, inbox_id, thread_id, from_name, from_email, subject, body, label, edge, received_at,
        status, risk, intent, desk, urgency, sentiment, summary, confidence, route_reason,
        facts_json, facts_repaired_json, reply_subject, reply_body, draft_revision, approval_state,
        approved_at, rejected_at, sent_at, sent_message_id, model_mode, escalation_reason,
        risk_flags_json, injection_signals_json, sensitive_types_json, policy_checks_json, memory_notes_json,
        final_issues_json, gate_summary, latency_ms, tokens_in, tokens_out, cost_usd, queue_order, created_at, updated_at
      ) VALUES (
        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
        ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21,
        ?22, ?23, ?24, ?25, ?26, ?27,
        ?28, ?29, ?30, ?31, ?32, ?33,
        ?34, ?35, ?36, ?37, ?38,
        ?39, ?40, ?41, ?42, ?43, ?44, ?45, ?46, ?47
      )
      ON CONFLICT(id) DO UPDATE SET
        source = excluded.source, external_id = excluded.external_id, inbox_id = excluded.inbox_id,
        thread_id = excluded.thread_id, from_name = excluded.from_name, from_email = excluded.from_email,
        subject = excluded.subject, body = excluded.body, label = excluded.label, edge = excluded.edge,
        received_at = excluded.received_at, status = excluded.status, risk = excluded.risk, intent = excluded.intent,
        desk = excluded.desk, urgency = excluded.urgency, sentiment = excluded.sentiment, summary = excluded.summary,
        confidence = excluded.confidence, route_reason = excluded.route_reason, facts_json = excluded.facts_json,
        facts_repaired_json = excluded.facts_repaired_json, reply_subject = excluded.reply_subject,
        reply_body = excluded.reply_body, draft_revision = excluded.draft_revision, approval_state = excluded.approval_state,
        approved_at = excluded.approved_at, rejected_at = excluded.rejected_at, sent_at = excluded.sent_at,
        sent_message_id = excluded.sent_message_id, model_mode = excluded.model_mode,
        escalation_reason = excluded.escalation_reason, risk_flags_json = excluded.risk_flags_json,
        injection_signals_json = excluded.injection_signals_json, sensitive_types_json = excluded.sensitive_types_json,
        policy_checks_json = excluded.policy_checks_json, memory_notes_json = excluded.memory_notes_json,
        final_issues_json = excluded.final_issues_json, gate_summary = excluded.gate_summary,
        latency_ms = excluded.latency_ms, tokens_in = excluded.tokens_in, tokens_out = excluded.tokens_out,
        cost_usd = excluded.cost_usd, queue_order = excluded.queue_order, updated_at = excluded.updated_at`
    )
    .bind(
      record.id,
      record.source,
      meta.externalId ?? mail.external_id ?? mail.id ?? null,
      meta.inboxId ?? null,
      meta.threadId ?? mail.thread_id ?? null,
      mail.from?.name ?? 'Unknown sender',
      mail.from?.email ?? 'unknown@example.com',
      mail.subject ?? '(no subject)',
      mail.text ?? '',
      mail.label ?? null,
      mail.edge ?? null,
      mail.received_at ?? now,
      record.status,
      record.risk,
      record.intent,
      record.desk,
      record.urgency,
      record.sentiment,
      record.summary,
      record.confidence,
      record.route_reason,
      JSON.stringify(record.facts ?? {}),
      JSON.stringify(record.facts_repaired ?? []),
      record.reply_subject ?? null,
      record.reply_body ?? null,
      record.draft_revision ?? 0,
      record.approval_state ?? 'none',
      record.approved_at ?? null,
      record.rejected_at ?? null,
      record.sent_at ?? null,
      record.sent_message_id ?? null,
      record.model_mode,
      record.escalation_reason ?? null,
      JSON.stringify(record.risk_flags ?? []),
      JSON.stringify(record.injection_signals ?? []),
      JSON.stringify(record.sensitive_types ?? []),
      JSON.stringify(record.policy_checks ?? []),
      JSON.stringify(record.memory_notes ?? []),
      JSON.stringify(record.final_issues ?? []),
      record.gate_summary ?? null,
      record.latency_ms ?? 0,
      record.tokens_in ?? 0,
      record.tokens_out ?? 0,
      record.cost_usd ?? 0,
      queueOrder,
      record.created_at ?? now,
      now
    );

  const statements = [
    caseStatement,
    db.prepare('DELETE FROM steps WHERE case_id = ?1').bind(record.id),
    db.prepare('DELETE FROM tool_calls WHERE case_id = ?1').bind(record.id)
  ];
  for (const step of record.steps ?? []) {
    statements.push(
      db
        .prepare(
          `INSERT INTO steps (case_id, seq, agent_key, agent, role, model, status, title, summary, output_json,
            latency_ms, tokens_in, tokens_out, cost_usd, error_code, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`
        )
        .bind(
          record.id,
          step.seq,
          step.agent_key,
          step.agent,
          step.role,
          step.model ?? null,
          step.status,
          step.title ?? '',
          step.summary ?? '',
          step.output === null || step.output === undefined ? null : JSON.stringify(step.output),
          step.latency_ms ?? 0,
          step.tokens_in ?? 0,
          step.tokens_out ?? 0,
          step.cost_usd ?? 0,
          step.error_code ?? null,
          step.created_at ?? now
        )
    );
  }
  for (const [index, tool] of (record.tool_calls ?? []).entries()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO tool_calls (case_id, seq, tool, scope, status, gate, rule, args_json, result_json, reason, approved_at, rejected_at, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`
        )
        .bind(
          record.id,
          tool.seq ?? index + 1,
          tool.tool,
          tool.scope ?? 'Workspace',
          tool.status,
          tool.gate ?? null,
          tool.rule ?? null,
          JSON.stringify(tool.args ?? {}),
          tool.result ? JSON.stringify(tool.result) : null,
          tool.reason ?? '',
          tool.approved_at ?? null,
          tool.rejected_at ?? null,
          tool.created_at ?? now
        )
    );
  }
  const contact = String(mail.from?.email ?? '').toLowerCase();
  for (const [index, content] of (record.memories_to_save ?? []).entries()) {
    statements.push(
      db
        .prepare(
          'INSERT OR IGNORE INTO memories (id, contact, content, source_case_id, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
        )
        .bind(
          `mem-${hashString(`${contact}:${content}`).toString(36)}-${index}`,
          contact,
          content,
          record.id,
          record.source,
          now
        )
    );
  }
  statements.push(
    db
      .prepare('INSERT INTO events (kind, case_id, detail, created_at) VALUES (?1, ?2, ?3, ?4)')
      .bind('case.saved', record.id, `${record.source}:${record.status}`, now)
  );
  await db.batch(statements);
  return record.id;
}

export async function updateCaseFields(db, id, fields) {
  const sets = [];
  const values = [];
  let index = 1;
  for (const [key, value] of Object.entries(fields)) {
    const column = CASE_FIELD_TO_COLUMN[key];
    if (!column) continue;
    sets.push(`${column} = ?${index}`);
    const stored = key === 'policyChecks' ? JSON.stringify(value ?? []) : (value ?? null);
    values.push(stored);
    index += 1;
  }
  if (sets.length === 0) return;
  values.push(id);
  await db
    .prepare(`UPDATE cases SET ${sets.join(', ')} WHERE id = ?${index}`)
    .bind(...values)
    .run();
}

export async function replaceToolCalls(db, caseId, tools, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const statements = [db.prepare('DELETE FROM tool_calls WHERE case_id = ?1').bind(caseId)];
  for (const [index, tool] of (tools ?? []).entries()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO tool_calls (case_id, seq, tool, scope, status, gate, rule, args_json, result_json, reason, approved_at, rejected_at, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`
        )
        .bind(
          caseId,
          tool.seq ?? index + 1,
          tool.tool,
          tool.scope ?? 'Workspace',
          tool.status,
          tool.gate ?? null,
          tool.rule ?? null,
          JSON.stringify(tool.args ?? {}),
          tool.result ? JSON.stringify(tool.result) : null,
          tool.reason ?? '',
          tool.approved_at ?? null,
          tool.rejected_at ?? null,
          tool.created_at ?? now
        )
    );
  }
  await db.batch(statements);
}

export async function getMemories(db, contact, limit = 6) {
  const rows = await db
    .prepare(
      'SELECT id, contact, content, source_case_id, source, created_at FROM memories WHERE contact = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2'
    )
    .bind(String(contact ?? '').toLowerCase(), limit)
    .all();
  return rows.results ?? [];
}

export async function getSetting(db, key, fallback = null) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?1').bind(key).first();
  return row?.value ?? fallback;
}

export async function setSetting(db, key, value, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  await db
    .prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    )
    .bind(key, String(value), now)
    .run();
}

export async function getCounter(db, key) {
  const row = await db.prepare('SELECT value FROM counters WHERE key = ?1').bind(key).first();
  return Number(row?.value ?? 0);
}

export async function incrementCounter(db, key, by = 1, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const row = await db
    .prepare(
      `INSERT INTO counters (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = value + excluded.value, updated_at = excluded.updated_at
       RETURNING value`
    )
    .bind(key, by, now)
    .first();
  return Number(row?.value ?? by);
}

export async function logEvent(db, kind, detail, caseId = null, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  await db
    .prepare('INSERT INTO events (kind, case_id, detail, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(kind, caseId, detail ?? null, now)
    .run();
}
