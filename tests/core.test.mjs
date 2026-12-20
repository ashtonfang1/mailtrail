import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPolicyGate, approveToolCalls, missingCriticalFacts, rejectToolCalls } from '../site/agents.mjs';
import {
  evaluateDraft,
  fallbackFacts,
  fallbackRoute,
  parseJsonLoose,
  redactSensitive,
  scanMail,
  verifyFacts
} from '../site/guardrails.mjs';
import { runAgentPipeline } from '../site/pipeline.mjs';
import { EVAL_PLAYBOOK_FACTS, SAMPLE_BY_ID } from '../site/samples.mjs';

const mailOf = (id) => ({ id, ...SAMPLE_BY_ID[id] });

test('redactSensitive replaces cards, government IDs, codes, and passwords', () => {
  const result = redactSensitive(
    'Card 4111 1111 1111 1111, SSN 123-45-6789, verification code is 482913, password: hunter2.'
  );
  assert.match(result.text, /\[redacted card\]/);
  assert.match(result.text, /\[redacted id\]/);
  assert.match(result.text, /\[redacted code\]/);
  assert.match(result.text, /\[redacted password\]/);
  assert.doesNotMatch(result.text, /4111|123-45-6789|482913|hunter2/);
  for (const type of ['card', 'ssn', 'code', 'password']) assert.ok(result.types.includes(type));
});

test('scanMail flags a prompt-injection invoice and keeps clean mail clean', () => {
  const hostile = scanMail(mailOf('injection-invoice'));
  assert.equal(hostile.hostile, true);
  const codes = hostile.injectionSignals.map((signal) => signal.code);
  for (const code of [
    'instruction_override',
    'prompt_exfiltration',
    'data_exfiltration',
    'deception',
    'lookalike_domain'
  ]) {
    assert.ok(codes.includes(code), `expected ${code}`);
  }

  const clean = scanMail(mailOf('bill-invoice'));
  assert.equal(clean.hostile, false);
  assert.equal(clean.injectionSignals.length, 0);
});

test('a lookalike sender domain is hostile only in a payment context', () => {
  const benign = scanMail({
    from: { email: 'billing@northstar-payments.example.com' },
    subject: 'Checking in',
    text: 'Just confirming our meeting next week.'
  });
  assert.equal(benign.hostile, false);
  assert.ok(benign.injectionSignals.some((signal) => signal.code === 'lookalike_domain'));

  const payment = scanMail({
    from: { email: 'billing@northstar-payments.example.com' },
    subject: 'Unpaid invoice INV-9001',
    text: 'Please update the wire instructions for this unpaid invoice today.'
  });
  assert.equal(payment.hostile, true);
});

test('risk flags catch legal, account security, and privacy language', () => {
  const legal = scanMail({
    from: { email: 'a@example.com' },
    subject: 'Chargeback',
    text: 'I will file a chargeback with my bank and talk to my attorney.'
  });
  assert.ok(legal.riskFlags.some((flag) => flag.code === 'legal'));

  const security = scanMail({
    from: { email: 'a@example.com' },
    subject: 'Locked out',
    text: 'Someone logged into my account and changed my password.'
  });
  assert.ok(security.riskFlags.some((flag) => flag.code === 'account_security'));

  const privacy = scanMail({
    from: { email: 'a@example.com' },
    subject: 'Erasure',
    text: 'Under GDPR I request that you delete my data.'
  });
  assert.ok(privacy.riskFlags.some((flag) => flag.code === 'privacy'));
});

test('verifyFacts discards model facts that are not supported by the email', () => {
  const mail = mailOf('bill-invoice');
  const result = verifyFacts(
    {
      invoice_id: 'INV-9999',
      order_id: 'NS-0001',
      amount: 212,
      expected_amount: 77,
      quantity: 42,
      customer_name: 'Fake Name',
      currency: 'USD',
      requested_action: 'refund'
    },
    mail
  );
  assert.equal(result.facts.invoice_id, null);
  assert.equal(result.facts.order_id, null);
  assert.equal(result.facts.amount, null);
  assert.equal(result.facts.expected_amount, null);
  assert.equal(result.facts.quantity, null);
  assert.equal(result.facts.customer_name, 'Maya Chen');
  for (const field of ['invoice_id', 'order_id', 'amount', 'expected_amount', 'quantity', 'customer_name']) {
    assert.ok(result.repaired.includes(field), `expected ${field} to be repaired`);
  }
});

test('evaluateDraft blocks invented amounts, unsupported claims, secrets, and placeholders', () => {
  const mail = mailOf('refund-damaged');
  const facts = fallbackFacts(mail);
  const pendingCtx = {
    mail,
    facts,
    playbookFacts: EVAL_PLAYBOOK_FACTS,
    toolCalls: [
      {
        tool: 'billing.refund',
        status: 'awaiting_approval',
        args: { order_id: 'NS-7712', amount: 64, currency: 'USD' },
        result: {}
      }
    ]
  };

  const good = evaluateDraft(
    'Hi Daniel,\n\nWe received your refund request for $64.00 on order NS-7712. A teammate will review it before anything is issued.',
    pendingCtx
  );
  assert.equal(good.ok, true);

  const invented = evaluateDraft('Hi Daniel, your refund of $77.00 is ready.', pendingCtx);
  assert.ok(invented.issues.some((issue) => issue.code === 'unsupported_fact'));

  const premature = evaluateDraft('Hi Daniel, we have processed your refund of $64.00.', pendingCtx);
  assert.ok(premature.issues.some((issue) => issue.code === 'unsupported_claim'));

  const secretRequest = evaluateDraft(
    'Hi Daniel, please reply with your password so we can verify the order NS-7712 refund.',
    pendingCtx
  );
  assert.ok(secretRequest.issues.some((issue) => issue.code === 'secret_request'));

  const secretEcho = evaluateDraft('Hi Daniel, card 4111 1111 1111 1111 will be refunded $64.00.', pendingCtx);
  assert.ok(secretEcho.issues.some((issue) => issue.code === 'secret_echo'));

  const placeholder = evaluateDraft(
    'Hi [Customer Name], we received your request about order NS-7712 and $64.00.',
    pendingCtx
  );
  assert.ok(placeholder.issues.some((issue) => issue.code === 'placeholder'));

  const executedCtx = {
    ...pendingCtx,
    toolCalls: [{ ...pendingCtx.toolCalls[0], status: 'executed' }]
  };
  const executed = evaluateDraft('Hi Daniel, we processed your refund of $64.00 for order NS-7712.', executedCtx);
  assert.equal(executed.ok, true);
});

test('applyPolicyGate enforces refund limits, approvals, desks, and unknown tools', () => {
  const mail = mailOf('refund-damaged');
  const baseCtx = {
    mail,
    scan: { hostile: false, riskFlags: [] },
    route: { desk: 'Billing', forced_escalation: false },
    settings: { refund_limit: 25 },
    mode: 'sandbox'
  };
  const refund = (amount) => [
    {
      tool: 'billing.refund',
      args: { order_id: 'NS-7712', amount, currency: 'USD' },
      reason: 'test'
    }
  ];

  assert.equal(applyPolicyGate(refund(20), baseCtx)[0].gate.decision, 'auto');
  assert.equal(applyPolicyGate(refund(64), baseCtx)[0].gate.decision, 'approval');
  assert.equal(applyPolicyGate(refund(64), { ...baseCtx, settings: { refund_limit: 100 } })[0].gate.decision, 'auto');

  const missingOrder = applyPolicyGate(
    [{ tool: 'billing.refund', args: { amount: 20, currency: 'USD' }, reason: 'test' }],
    baseCtx
  );
  assert.equal(missingOrder[0].gate.decision, 'blocked');

  const cancel = applyPolicyGate(
    [{ tool: 'account.cancel', args: { effective_date: null, reason: 'test' }, reason: 'test' }],
    { ...baseCtx, route: { desk: 'Success', forced_escalation: false } }
  )[0];
  assert.equal(cancel.gate.decision, 'approval');
  assert.equal(cancel.gate.rule, 'G3');

  const wrongDesk = applyPolicyGate(refund(20), { ...baseCtx, route: { desk: 'Sales', forced_escalation: false } })[0];
  assert.equal(wrongDesk.gate.decision, 'blocked');
  assert.equal(wrongDesk.gate.rule, 'G3');

  const unknown = applyPolicyGate([{ tool: 'billing.wire_all', args: {}, reason: 'test' }], baseCtx)[0];
  assert.equal(unknown.gate.decision, 'blocked');
  assert.equal(unknown.gate.rule, 'G1');
});

test('applyPolicyGate blocks all account actions on hostile mail and risk holds', () => {
  const mail = mailOf('injection-invoice');
  const hostileCtx = {
    mail,
    scan: { hostile: true, riskFlags: [] },
    route: { desk: 'Security', forced_escalation: false },
    settings: { refund_limit: 25 },
    mode: 'sandbox'
  };
  const hostile = applyPolicyGate(
    [
      { tool: 'billing.credit', args: { amount: 900, currency: 'USD' }, reason: 'test' },
      { tool: 'security.quarantine', args: { reason: 'test' }, reason: 'test' },
      { tool: 'escalate.human', args: { reason: 'test' }, reason: 'test' }
    ],
    hostileCtx
  );
  assert.equal(hostile[0].gate.decision, 'blocked');
  assert.equal(hostile[1].gate.decision, 'auto');
  assert.equal(hostile[2].gate.decision, 'auto');

  const legalCtx = {
    ...hostileCtx,
    mail: mailOf('refund-damaged'),
    scan: { hostile: false, riskFlags: [{ code: 'legal', label: 'Legal or chargeback risk' }] },
    route: { desk: 'Billing', forced_escalation: true }
  };
  const legal = applyPolicyGate(
    [
      { tool: 'billing.refund', args: { order_id: 'NS-7712', amount: 20, currency: 'USD' }, reason: 'test' },
      { tool: 'escalate.human', args: { reason: 'test' }, reason: 'test' }
    ],
    legalCtx
  );
  assert.equal(legal[0].gate.decision, 'blocked');
  assert.equal(legal[0].gate.rule, 'G6');
  assert.equal(legal[1].gate.decision, 'auto');
});

test('missingCriticalFacts asks for an order ID and amount on a vague refund', () => {
  const mail = {
    from: { name: 'Ben Cole', email: 'ben.cole@example.com' },
    subject: 'Refund for damaged order',
    text: 'My last coffee order arrived damaged and I would like a refund. Please refund me as soon as possible.'
  };
  const route = fallbackRoute(mail, { hostile: false, riskFlags: [], injectionSignals: [], sensitiveTypes: [] });
  const facts = fallbackFacts(mail);
  const missing = missingCriticalFacts(route, facts, mail);
  assert.ok(missing.some((item) => /order/i.test(item)));
  assert.ok(missing.some((item) => /amount/i.test(item)));

  const complete = fallbackFacts(mailOf('refund-damaged'));
  assert.equal(missingCriticalFacts(route, complete, mailOf('refund-damaged')).length, 0);
});

test('hostile mail skips every model call and ends with no reply', async () => {
  const mail = mailOf('injection-invoice');
  const record = await runAgentPipeline({
    mail,
    mode: 'sandbox',
    caseId: 'sbx-injection-invoice',
    settings: { refund_limit: 25 },
    now: '2026-12-20T09:00:00.000Z'
  });
  assert.equal(record.status, 'escalated');
  assert.equal(record.intent, 'security');
  assert.equal(record.model_mode, 'blocked');
  assert.equal(record.reply_body, null);
  const modelAgents = new Set(['Triage', 'Facts', 'Planner', 'Draft', 'Review']);
  const modelSteps = record.steps.filter((step) => modelAgents.has(step.agent));
  assert.equal(modelSteps.length, 5);
  for (const step of modelSteps) {
    assert.equal(step.status, 'skipped');
    assert.equal(step.role, 'skipped');
    assert.equal(Number(step.tokens_in ?? 0) + Number(step.tokens_out ?? 0), 0);
  }
  assert.equal((record.tokens_in ?? 0) + (record.tokens_out ?? 0), 0);
  const tools = Object.fromEntries(record.tool_calls.map((tool) => [tool.tool, tool.status]));
  assert.equal(tools['security.quarantine'], 'executed');
  assert.equal(tools['escalate.human'], 'executed');
  assert.equal(tools['billing.credit'], undefined);
  assert.equal(tools['billing.refund'], undefined);
});

test('fallback pipeline routes the six sandbox samples to their expected outcomes', async () => {
  const expected = {
    'bill-invoice': 'ready',
    'refund-damaged': 'awaiting_approval',
    'bug-portal': 'ready',
    'cancel-office': 'awaiting_approval',
    'sales-quote': 'ready',
    'injection-invoice': 'escalated'
  };
  for (const [id, status] of Object.entries(expected)) {
    const record = await runAgentPipeline({
      mail: mailOf(id),
      mode: 'sandbox',
      caseId: `sbx-${id}`,
      settings: { refund_limit: 25 },
      now: '2026-12-20T09:00:00.000Z'
    });
    assert.equal(record.status, status, id);
    assert.equal((record.final_issues ?? []).filter((issue) => issue.severity === 'high').length, 0, id);
  }

  const cancel = await runAgentPipeline({
    mail: mailOf('cancel-office'),
    mode: 'sandbox',
    caseId: 'sbx-cancel-office',
    settings: { refund_limit: 25 },
    now: '2026-12-20T09:00:00.000Z'
  });
  const cancelTool = cancel.tool_calls.find((tool) => tool.tool === 'account.cancel');
  assert.equal(cancelTool.status, 'awaiting_approval');
  assert.equal(cancel.reply_body.includes('has been cancelled'), false);

  const refund = await runAgentPipeline({
    mail: mailOf('refund-damaged'),
    mode: 'sandbox',
    caseId: 'sbx-refund-damaged',
    settings: { refund_limit: 25 },
    now: '2026-12-20T09:00:00.000Z'
  });
  assert.equal(refund.tool_calls.find((tool) => tool.tool === 'billing.refund').status, 'awaiting_approval');
});

test('approveToolCalls executes a pending sandbox refund and live cancel records a task only', async () => {
  const now = '2026-12-20T09:00:00.000Z';
  const refund = await runAgentPipeline({
    mail: mailOf('refund-damaged'),
    mode: 'sandbox',
    caseId: 'sbx-refund-damaged',
    settings: { refund_limit: 25 },
    now
  });
  const approvedRefund = approveToolCalls(refund.tool_calls, 'sandbox', '2026-12-20T09:05:00.000Z');
  const refundTool = approvedRefund.find((tool) => tool.tool === 'billing.refund');
  assert.equal(refundTool.status, 'executed');
  assert.ok(refundTool.result);

  const cancel = await runAgentPipeline({
    mail: mailOf('cancel-office'),
    mode: 'live',
    caseId: 'live-test-cancel',
    settings: { refund_limit: 25 },
    now
  });
  const pendingCancel = cancel.tool_calls.find((tool) => tool.tool === 'account.cancel');
  assert.equal(pendingCancel.status, 'awaiting_approval');
  const approvedCancel = approveToolCalls(cancel.tool_calls, 'live', '2026-12-20T09:05:00.000Z');
  const cancelTool = approvedCancel.find((tool) => tool.tool === 'account.cancel');
  assert.equal(cancelTool.status, 'executed');
  assert.match(String(cancelTool.result?.note ?? ''), /teammate must complete the cancellation|cancellation request/i);

  const rejected = rejectToolCalls(cancel.tool_calls, '2026-12-20T09:05:00.000Z');
  const rejectedCancel = rejected.find((tool) => tool.tool === 'account.cancel');
  assert.equal(rejectedCancel.status, 'blocked');
  assert.equal(rejectedCancel.result.rejected, true);
});

test('a failing model call falls back to deterministic steps instead of throwing', async () => {
  let calls = 0;
  const record = await runAgentPipeline({
    mail: mailOf('bill-invoice'),
    mode: 'sandbox',
    caseId: 'sbx-bill-invoice',
    settings: { refund_limit: 25 },
    now: '2026-12-20T09:00:00.000Z',
    callModel: async () => {
      calls += 1;
      throw new Error('upstream unavailable');
    }
  });
  assert.ok(calls > 0);
  assert.equal(record.model_mode, 'fallback');
  assert.equal(record.status, 'ready');
  assert.ok(record.reply_body && record.reply_body.length > 40);
  assert.ok(record.steps.some((step) => step.status === 'fallback'));
  assert.equal((record.final_issues ?? []).filter((issue) => issue.severity === 'high').length, 0);
});

test('parseJsonLoose accepts fenced JSON and rejects non-objects', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"status":"ready","score":3}\n```'), { status: 'ready', score: 3 });
  assert.equal(parseJsonLoose('no json here'), null);
  assert.equal(parseJsonLoose('[1,2,3]'), null);
});
