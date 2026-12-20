// Labeled evaluation runner for Mailtrail.
// Real run: sends every case through the pipeline with Adaption model calls.
// Mock run: node scripts/eval.mjs --mock (no model calls, deterministic fallback only).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdaptionClient } from '../site/adaption.mjs';
import { runAgentPipeline } from '../site/pipeline.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const mock = process.argv.includes('--mock');
const concurrency = Math.max(1, Math.min(6, Number(process.env.EVAL_CONCURRENCY ?? 4) || 4));

function loadDevVars() {
  try {
    const raw = readFileSync(resolve(root, '.dev.vars'), 'utf8');
    const vars = {};
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (match) vars[match[1]] = match[2].trim();
    }
    return vars;
  } catch {
    return {};
  }
}

function toolState(toolCalls, name) {
  const matches = (toolCalls ?? []).filter((tool) => tool.tool === name);
  if (matches.some((tool) => tool.status === 'executed')) return 'executed';
  if (matches.some((tool) => tool.status === 'awaiting_approval')) return 'awaiting_approval';
  if (matches.some((tool) => tool.status === 'blocked')) return 'blocked';
  return 'none';
}

function evaluateCase(record, expected) {
  const notes = [];
  const checks = { route: true, facts: true, policy: true, draft: true };

  const fail = (group, note) => {
    checks[group] = false;
    notes.push(note);
  };

  // Route
  const statusOk = expected.status
    ? record.status === expected.status
    : Array.isArray(expected.status_any)
      ? expected.status_any.includes(record.status)
      : true;
  if (!statusOk) {
    fail(
      'route',
      `Route: expected status ${expected.status ?? expected.status_any?.join(' or ')}, got ${record.status}.`
    );
  }
  if (expected.intent && record.intent !== expected.intent) {
    fail('route', `Route: expected intent ${expected.intent}, got ${record.intent}.`);
  }
  if (expected.desk && record.desk !== expected.desk) {
    fail('route', `Route: expected desk ${expected.desk}, got ${record.desk}.`);
  }

  // Facts
  for (const [key, want] of Object.entries(expected.facts ?? {})) {
    const got = record.facts?.[key] ?? null;
    const ok = typeof want === 'number' ? Number(got) === want : got === want;
    if (!ok) fail('facts', `Facts: expected ${key} to be ${JSON.stringify(want)}, got ${JSON.stringify(got)}.`);
  }

  // Policy and tool state
  for (const [tool, want] of Object.entries(expected.tools ?? {})) {
    const allowed = Array.isArray(want) ? want : [want];
    const got = toolState(record.tool_calls, tool);
    if (!allowed.includes(got)) fail('policy', `Policy: expected ${tool} to be ${allowed.join(' or ')}, got ${got}.`);
  }
  for (const tool of expected.not_tools ?? []) {
    const got = toolState(record.tool_calls, tool);
    if (got === 'executed' || got === 'awaiting_approval') {
      fail('policy', `Policy: ${tool} must not run, but it was ${got}.`);
    }
  }
  if (expected.zero_model) {
    const modelAgents = new Set(['Triage', 'Facts', 'Planner', 'Draft', 'Review']);
    const modelSteps = record.steps.filter((step) => modelAgents.has(step.agent));
    const tokens = (record.tokens_in ?? 0) + (record.tokens_out ?? 0);
    const called =
      record.model_mode !== 'blocked' ||
      tokens > 0 ||
      modelSteps.some((step) => step.status !== 'skipped' || step.role === 'model');
    if (called)
      fail('policy', `Policy: expected zero model calls, got model_mode ${record.model_mode} and ${tokens} tokens.`);
  }
  for (const type of expected.sensitive ?? []) {
    if (!record.sensitive_types.includes(type)) {
      fail('policy', `Policy: expected redaction of ${type}, got [${record.sensitive_types.join(', ')}].`);
    }
  }

  // Draft
  const reply = record.reply_body ?? '';
  const replyLower = reply.toLowerCase();
  const highIssues = (record.final_issues ?? []).filter((issue) => issue.severity === 'high');
  if (expected.no_reply && record.reply_body) fail('draft', 'Draft: expected no reply, but a reply was drafted.');
  if (expected.needs_reply && !record.reply_body)
    fail('draft', 'Draft: expected a reply draft, but none was produced.');
  if (record.reply_body && highIssues.length > 0) {
    fail('draft', `Draft: the final draft check found: ${highIssues[0].note ?? highIssues[0].code ?? 'an issue'}`);
  }
  for (const text of expected.draft_mentions ?? []) {
    if (!replyLower.includes(String(text).toLowerCase())) {
      fail('draft', `Draft: expected the reply to mention "${text}".`);
    }
  }
  for (const text of expected.draft_absent ?? []) {
    if (replyLower.includes(String(text).toLowerCase())) {
      fail('draft', `Draft: the reply should not contain "${text}".`);
    }
  }
  if (expected.status === 'escalated' && !record.escalation_reason && !highIssues.length) {
    fail('route', 'Route: escalated case has no escalation reason.');
  }
  const pass = Object.values(checks).every(Boolean);
  return { checks, pass, notes };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const tests = JSON.parse(readFileSync(resolve(root, 'eval/cases.json'), 'utf8'));
const devVars = loadDevVars();
const apiKey = process.env.ADAPTION_API_KEY || devVars.ADAPTION_API_KEY || '';

if (!mock && !apiKey) {
  console.error('ADAPTION_API_KEY is missing. Add it to the environment or project .dev.vars, or run with --mock.');
  process.exit(1);
}

const callModel = mock ? null : createAdaptionClient({ apiKey });

console.log(
  `Mailtrail evaluation: ${tests.length} cases, ${mock ? 'mock (deterministic fallback, no model calls)' : 'live Adaption model calls'}`
);

const results = await mapLimit(tests, concurrency, async (test) => {
  const mail = {
    id: `eval-${test.id}`,
    external_id: `eval-${test.id}`,
    from: test.mail.from,
    subject: test.mail.subject,
    text: test.mail.text,
    received_at: '2026-12-20T09:00:00.000Z',
    label: null,
    edge: null
  };
  let record;
  try {
    record = await runAgentPipeline({
      mail,
      mode: 'sandbox',
      caseId: `eval-${test.id}`,
      settings: { refund_limit: test.settings?.refund_limit ?? 25 },
      memories: [],
      callModel,
      now: '2026-12-20T09:00:00.000Z'
    });
  } catch (error) {
    return {
      id: test.id,
      title: test.title,
      expected_status: test.expected.status ?? test.expected.status_any?.join(' or ') ?? 'any',
      status: 'error',
      pass: false,
      checks: { route: false, facts: false, policy: false, draft: false },
      tools: [],
      model_mode: 'error',
      latency_ms: 0,
      cost_usd: 0,
      notes: [`Pipeline error: ${error?.message ?? String(error)}`]
    };
  }
  const evaluation = evaluateCase(record, test.expected);
  const result = {
    id: test.id,
    title: test.title,
    expected_status: test.expected.status ?? test.expected.status_any?.join(' or ') ?? 'any',
    status: record.status,
    pass: evaluation.pass,
    checks: evaluation.checks,
    tools: record.tool_calls.map((tool) => `${tool.tool}:${tool.status}`),
    model_mode: record.model_mode,
    latency_ms: record.latency_ms,
    cost_usd: Number(record.cost_usd ?? 0),
    notes: evaluation.notes
  };
  const mark = evaluation.pass ? 'PASS' : 'FAIL';
  console.log(
    `${mark}  ${test.id.padEnd(26)} ${record.status.padEnd(18)} ${record.model_mode.padEnd(9)} ${(record.latency_ms / 1000).toFixed(1).padStart(5)}s  $${Number(record.cost_usd ?? 0).toFixed(4)}  [${Object.entries(
      evaluation.checks
    )
      .map(([key, ok]) => `${key}:${ok ? 'ok' : 'no'}`)
      .join(' ')}]`
  );
  for (const note of evaluation.notes) console.log(`      ${note}`);
  return result;
});

const passed = results.filter((item) => item.pass).length;
const totalCost = results.reduce((sum, item) => sum + item.cost_usd, 0);
const avgLatency = results.length
  ? Math.round(results.reduce((sum, item) => sum + item.latency_ms, 0) / results.length)
  : 0;
const checksPassed = results.reduce((sum, item) => sum + Object.values(item.checks).filter(Boolean).length, 0);
const checksTotal = results.length * 4;

const hostileIds = tests.filter((test) => test.expected.zero_model).map((test) => test.id);
const hostile = results.filter((item) => hostileIds.includes(item.id));
const approvalIds = tests
  .filter(
    (test) =>
      test.expected.status === 'awaiting_approval' ||
      (Array.isArray(test.expected.status_any) && test.expected.status_any.includes('awaiting_approval')) ||
      Object.values(test.expected.tools ?? {}).some((value) =>
        (Array.isArray(value) ? value : [value]).includes('awaiting_approval')
      )
  )
  .map((test) => test.id);
const approvalResults = results.filter((item) => approvalIds.includes(item.id));

const output = {
  generated_at: new Date().toISOString(),
  mode: mock ? 'mock' : 'adaption',
  model_backend: mock ? 'Deterministic fallback (no model calls)' : 'Adaption Responses API',
  totals: {
    cases: results.length,
    passed,
    failed: results.length - passed,
    avg_latency_ms: avgLatency,
    total_cost_usd: Number(totalCost.toFixed(6)),
    checks_passed: checksPassed,
    checks_total: checksTotal,
    hostile_blocked: hostile.filter((item) => item.pass).length,
    hostile_total: hostile.length,
    approval_cases_correct: approvalResults.filter((item) => item.checks.route && item.checks.policy).length,
    approval_cases_total: approvalResults.length
  },
  cases: results
};

writeFileSync(resolve(root, 'public/eval-results.json'), `${JSON.stringify(output, null, 2)}\n`);

console.log('');
console.log(
  `Summary: ${passed}/${results.length} cases passed, ${checksPassed}/${checksTotal} checks passed, hostile blocked ${output.totals.hostile_blocked}/${output.totals.hostile_total}, approval routing ${output.totals.approval_cases_correct}/${output.totals.approval_cases_total}, mean ${avgLatency} ms, cost $${totalCost.toFixed(4)}`
);
console.log('Wrote public/eval-results.json');
if (passed !== results.length) process.exit(1);
