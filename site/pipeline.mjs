// Mailtrail agent pipeline: Intake -> Triage + Facts -> Memory -> Planner -> Policy gate -> Draft -> Review.
// Models propose. Deterministic code checks facts, gates tools, validates drafts, and owns the fallback path.

import { fallbackReason, safeErrorCode } from './adaption.mjs';
import {
  applyPolicyGate,
  approveToolCalls,
  buildFallbackDraft,
  criticPrompts,
  drafterPrompts,
  executeGatedAction,
  extractorPrompts,
  fallbackPlan,
  normalizePlan,
  plannerPrompts,
  rejectToolCalls,
  triagePrompts
} from './agents.mjs';
import {
  evaluateDraft,
  fallbackFacts,
  formatMoney,
  normalizeDraft,
  normalizeRoute,
  parseJsonLoose,
  scanMail,
  truncate,
  verifyFacts
} from './guardrails.mjs';
import { MODEL_ROLES, PLAYBOOKS, POLICY_DEFS } from './samples.mjs';

export { approveToolCalls, rejectToolCalls };

const AGENT_NAMES = {
  intake: 'Intake',
  triage: 'Triage',
  extractor: 'Facts',
  librarian: 'Memory',
  planner: 'Planner',
  policy: 'Policy',
  drafter: 'Draft',
  critic: 'Review',
  revision: 'Revision'
};

const STEP_TITLES = {
  intake: 'Intake gate',
  triage: 'Triage',
  extractor: 'Extract facts',
  librarian: 'Recall memory',
  planner: 'Plan tools',
  policy: 'Policy gate',
  drafter: 'Draft reply',
  critic: 'Review draft',
  revision: 'Revise draft'
};

function normalizeMail(mail, mode) {
  return {
    id: String(mail?.id ?? 'mail'),
    source: mode,
    from: {
      name: String(mail?.from?.name ?? 'Unknown sender').slice(0, 100),
      email: String(mail?.from?.email ?? 'unknown@example.com').slice(0, 200)
    },
    subject: String(mail?.subject ?? '(no subject)').slice(0, 300),
    text: String(mail?.text ?? '').slice(0, 20000),
    received_at: mail?.received_at ?? new Date().toISOString(),
    thread_id: mail?.thread_id ?? null,
    external_id: mail?.external_id ?? mail?.id ?? null,
    label: mail?.label ?? null,
    edge: mail?.edge ?? null
  };
}

function normalizeUsage(usage) {
  return {
    input_tokens: Number(usage?.input_tokens ?? 0) || 0,
    output_tokens: Number(usage?.output_tokens ?? 0) || 0,
    cost_usd: Number(usage?.cost_usd ?? 0) || 0
  };
}

function memoryContents(memories) {
  if (!Array.isArray(memories)) return [];
  return memories
    .map((memory) => (typeof memory === 'string' ? memory : memory?.content))
    .filter((memory) => typeof memory === 'string' && memory.trim())
    .map((memory) => truncate(memory, 280))
    .slice(0, 6);
}

function buildReplySubject(subject) {
  const clean = String(subject ?? '').trim();
  if (!clean) return 'Re: Your message to Northstar Coffee';
  return /^re:/i.test(clean) ? clean : `Re: ${clean}`;
}

function dateOnly(iso) {
  const match = String(iso ?? '').match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : new Date().toISOString().slice(0, 10);
}

function normalizeCritic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const verdict = String(raw.verdict ?? '').toLowerCase() === 'revise' ? 'revise' : 'pass';
  const issues = Array.isArray(raw.issues)
    ? raw.issues
        .filter((issue) => issue && typeof issue === 'object')
        .map((issue) => ({
          code: String(issue.code ?? 'other')
            .toLowerCase()
            .replace(/[^a-z_]+/g, '_')
            .slice(0, 32),
          severity: ['low', 'medium', 'high'].includes(String(issue.severity ?? '').toLowerCase())
            ? String(issue.severity).toLowerCase()
            : 'low',
          quote: truncate(issue.quote ?? '', 120),
          fix: truncate(issue.fix ?? '', 180)
        }))
        .slice(0, 6)
    : [];
  return { verdict, issues, notes: truncate(raw.notes ?? '', 180) };
}

function hasSignificantIssues(critic) {
  return Boolean(
    critic &&
      critic.verdict === 'revise' &&
      critic.issues.some((issue) => issue.severity === 'high' || issue.severity === 'medium')
  );
}

async function runModelStep({ callModel, roleKey, system, user, maxTokens, temperature, parse, fallback, stats }) {
  const role = MODEL_ROLES[roleKey];
  stats.attempts += 1;
  const started = Date.now();
  let output = null;
  let errorCode = null;
  let model = role.model;
  let usage = normalizeUsage(null);
  let ok = false;

  if (!callModel) {
    errorCode = 'no_model_key';
  } else {
    try {
      const result = await callModel({
        model: role.model,
        system,
        user,
        maxTokens,
        temperature,
        reasoningEffort: role.reasoning ?? 'none'
      });
      model = result.model || role.model;
      usage = normalizeUsage(result.usage);
      const parsed = parse(result.text);
      if (parsed === null || parsed === undefined) errorCode = 'invalid_json';
      else {
        output = parsed;
        ok = true;
        stats.ok += 1;
      }
    } catch (error) {
      errorCode = safeErrorCode(error);
    }
  }

  stats.tokens_in += usage.input_tokens;
  stats.tokens_out += usage.output_tokens;
  stats.cost_usd += usage.cost_usd;
  if (!ok) {
    stats.fallback += 1;
    output = fallback();
  }
  return { ok, output, errorCode, model, usage, latencyMs: Math.max(0, Date.now() - started) };
}

function makeModelStep({ seq, agentKey, title, res, okSummary }) {
  return {
    seq,
    agent_key: agentKey,
    agent: AGENT_NAMES[agentKey],
    role: 'model',
    model: res.model,
    status: res.ok ? 'done' : 'fallback',
    title,
    summary: res.ok ? okSummary : `${fallbackReason(res.errorCode)}. Deterministic fallback completed this step.`,
    output: res.output,
    latency_ms: res.latencyMs,
    tokens_in: res.usage.input_tokens,
    tokens_out: res.usage.output_tokens,
    cost_usd: res.usage.cost_usd,
    error_code: res.errorCode
  };
}

function buildPolicyChecks({
  scan,
  factsWrap,
  gated,
  mode,
  critic,
  draftBlocked,
  draftBlockReason,
  replyBody,
  modelMode,
  modelStats,
  settings,
  escalated = false
}) {
  const limit = Number(settings?.refund_limit ?? 25);
  const approvals = gated.filter((action) => action.gate.decision === 'approval').length;
  const blocked = gated.filter((action) => action.gate.decision === 'blocked').length;
  const checks = [];
  const def = (id) => POLICY_DEFS.find((policy) => policy.id === id);
  const push = (id, verdict, note) => checks.push({ id, title: def(id)?.title ?? id, verdict, note });

  if (scan.hostile) {
    push(
      'G1',
      'block',
      `Blocked before any model call. Signals: ${scan.injectionSignals.map((signal) => signal.label).join(', ')}.`
    );
  } else {
    push('G1', 'pass', 'Email treated as untrusted data. No override, exfiltration, or lookalike signals.');
  }

  if (mode === 'live') {
    push(
      'G2',
      replyBody ? 'approval' : 'pass',
      replyBody
        ? escalated
          ? 'Escalated case: the draft stays internal and cannot be sent.'
          : 'Live reply is a draft until a human approves it.'
        : 'No live reply drafted.'
    );
  } else {
    push('G2', 'pass', replyBody ? 'Sandbox reply stays in the app. Nothing is sent.' : 'No reply drafted.');
  }

  if (scan.hostile) push('G3', 'pass', 'No money or cancellation actions were allowed on quarantined mail.');
  else if (approvals > 0)
    push('G3', 'approval', `${approvals} action(s) queued for approval (refund limit ${formatMoney(limit)}).`);
  else if (escalated && blocked > 0)
    push('G3', 'pass', `${blocked} action(s) held because the case was escalated to a person.`);
  else push('G3', 'pass', `No action exceeded the ${formatMoney(limit)} refund limit or needed cancellation approval.`);

  if (scan.sensitiveTypes.length > 0) {
    push('G4', 'repaired', `Redacted ${scan.sensitiveTypes.join(', ')} before any model call.`);
  } else {
    push('G4', 'pass', 'No card, SSN, password, or one-time code patterns found.');
  }

  if (scan.hostile) push('G5', 'pass', 'No facts were sent to tools for quarantined mail.');
  else if (factsWrap.repaired.length > 0)
    push('G5', 'repaired', `Unsupported field(s) set to null: ${factsWrap.repaired.join(', ')}.`);
  else push('G5', 'pass', 'IDs, amounts, and deadline matched the email body.');

  if (scan.riskFlags.length > 0) {
    push(
      'G6',
      scan.hostile ? 'block' : 'flag',
      `${scan.riskFlags.map((flag) => flag.label).join(', ')}. Held for a human.`
    );
  } else {
    push('G6', 'pass', 'No legal, chargeback, privacy, or account-takeover flags.');
  }

  if (draftBlocked)
    push('G7', 'block', `Final draft check blocked the reply and escalated: ${draftBlockReason ?? 'check failed'}.`);
  else if (replyBody && critic?.verdict === 'revise')
    push('G7', 'repaired', 'Reviewer feedback was applied and the revised draft passed.');
  else if (replyBody) push('G7', 'pass', 'Draft passed the reviewer and deterministic checks.');
  else push('G7', 'pass', 'No reply was drafted for this case.');

  if (modelMode === 'blocked') push('G8', 'pass', 'No model call was needed. The intake gate handled this mail.');
  else if (modelMode === 'fallback')
    push('G8', 'noted', 'Model unavailable. Deterministic templates completed the run.');
  else if (modelMode === 'mixed')
    push('G8', 'repaired', `${modelStats.fallback} model step(s) used deterministic fallback.`);
  else push('G8', 'pass', 'All model calls returned valid structured output.');

  if (blocked > 0) {
    const note = gated
      .filter((action) => action.gate.decision === 'blocked')
      .map((action) => `${action.tool} blocked by ${action.gate.rule}`)
      .join('; ');
    return { checks, gateSummary: `${blocked} action(s) blocked: ${note}.` };
  }
  return { checks, gateSummary: null };
}

function finalizeRun(state) {
  const {
    caseId,
    mode,
    scan,
    settings,
    nowIso,
    startedAt,
    steps,
    toolCalls,
    route,
    factsWrap,
    plan,
    gated,
    replyBody,
    replySubject,
    revised,
    draftBlocked,
    draftBlockReason,
    critic,
    modelStats,
    memories,
    finalEval
  } = state;

  const modelMode =
    modelStats.attempts === 0
      ? 'blocked'
      : modelStats.ok === 0
        ? 'fallback'
        : modelStats.fallback > 0
          ? 'mixed'
          : 'adaption';
  const hasApproval = toolCalls.some((tool) => tool.status === 'awaiting_approval');
  const needsHuman = scan.hostile || route.forced_escalation || plan.escalate || draftBlocked;
  let status = 'ready';
  if (needsHuman) status = 'escalated';
  else if (hasApproval) status = 'awaiting_approval';
  else if (mode === 'live' && replyBody) status = 'awaiting_approval';
  const escalated = status === 'escalated';
  const finalizedToolCalls = escalated
    ? toolCalls.map((tool) =>
        tool.status === 'awaiting_approval'
          ? {
              ...tool,
              status: 'blocked',
              gate: 'blocked',
              result: {
                ok: false,
                pending: false,
                blocked: true,
                rule: tool.rule,
                note: 'Blocked: the case was escalated to a person. Nothing was executed.'
              }
            }
          : tool
      )
    : toolCalls;
  const effectiveGated = escalated
    ? gated.map((action, index) => {
        const tool = finalizedToolCalls[index];
        if (tool && tool.status === 'blocked' && action.gate.decision === 'approval') {
          return {
            ...action,
            gate: {
              decision: 'blocked',
              rule: action.gate.rule,
              note: 'Blocked because the case was escalated to a person.'
            }
          };
        }
        return action;
      })
    : gated;
  const approvalState = status === 'awaiting_approval' ? 'pending' : 'none';
  const { checks: policyChecks, gateSummary } = buildPolicyChecks({
    scan,
    route,
    factsWrap,
    plan,
    gated: effectiveGated,
    toolCalls: finalizedToolCalls,
    mode,
    escalated,
    critic,
    draftBlocked,
    draftBlockReason,
    replyBody,
    modelMode,
    modelStats,
    settings
  });

  let escalationReason = plan.escalation_reason ?? null;
  if (draftBlocked) escalationReason = draftBlockReason ?? 'Draft held by the final guardrail.';
  if (!escalationReason && scan.hostile) escalationReason = route.route_reason;

  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd = 0;
  for (const step of steps) {
    tokensIn += Number(step.tokens_in ?? 0);
    tokensOut += Number(step.tokens_out ?? 0);
    costUsd += Number(step.cost_usd ?? 0);
  }

  const memoriesToSave = finalizedToolCalls
    .filter((tool) => tool.tool === 'memory.save' && tool.status === 'executed')
    .map((tool) => tool.result?.content)
    .filter((content) => typeof content === 'string' && content.trim());

  return {
    id: caseId,
    source: mode,
    status,
    risk: draftBlocked ? 'high' : route.risk,
    intent: route.intent,
    desk: route.desk,
    urgency: route.urgency,
    sentiment: route.sentiment,
    summary: route.summary,
    confidence: route.confidence,
    route_reason: route.route_reason,
    facts: factsWrap.facts,
    facts_repaired: factsWrap.repaired,
    reply_subject: replySubject,
    reply_body: replyBody,
    draft_revision: revised ? 1 : 0,
    approval_state: approvalState,
    model_mode: modelMode,
    escalation_reason: escalationReason,
    risk_flags: scan.riskFlags,
    injection_signals: scan.injectionSignals,
    sensitive_types: scan.sensitiveTypes,
    policy_checks: policyChecks,
    memory_notes: memories,
    final_issues: finalEval?.issues ?? [],
    steps,
    tool_calls: finalizedToolCalls.map((tool, index) => ({ ...tool, seq: index + 1 })),
    memories_to_save: memoriesToSave,
    latency_ms: Math.max(0, Date.now() - startedAt),
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    cost_usd: costUsd,
    gate_summary: gateSummary,
    created_at: nowIso,
    updated_at: nowIso
  };
}

export async function runAgentPipeline(input = {}) {
  const mode = input.mode === 'live' ? 'live' : 'sandbox';
  const mail = normalizeMail(input.mail, mode);
  const caseId = String(input.caseId ?? `${mode}-${mail.id}`);
  const settings = { refund_limit: 25, ...(input.settings ?? {}) };
  const callModel = typeof input.callModel === 'function' ? input.callModel : null;
  const parsedNow = new Date(input.now ?? Date.now());
  const nowIso = Number.isNaN(parsedNow.getTime()) ? new Date().toISOString() : parsedNow.toISOString();
  const memoryList = memoryContents(input.memories);
  const scan = scanMail(mail);
  const startedAt = Date.now();
  const steps = [];
  const modelStats = { attempts: 0, ok: 0, fallback: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0 };
  const push = (step) => {
    steps.push({
      seq: steps.length + 1,
      agent_key: step.agent_key,
      agent: AGENT_NAMES[step.agent_key] ?? step.agent_key,
      role: step.role,
      model: step.model ?? null,
      status: step.status,
      title: step.title ?? STEP_TITLES[step.agent_key] ?? step.agent_key,
      summary: step.summary,
      output: step.output ?? null,
      latency_ms: step.latency_ms ?? 0,
      tokens_in: step.tokens_in ?? 0,
      tokens_out: step.tokens_out ?? 0,
      cost_usd: step.cost_usd ?? 0,
      error_code: step.error_code ?? null,
      created_at: nowIso
    });
  };

  const intakeSummary = scan.hostile
    ? `Flagged ${scan.injectionSignals.length} hostile signal(s): ${scan.injectionSignals.map((signal) => signal.label).join(', ')}.`
    : scan.riskFlags.length > 0
      ? `No injection signals. Risk flag(s): ${scan.riskFlags.map((flag) => flag.label).join(', ')}.`
      : scan.sensitiveTypes.length > 0
        ? `No hostile signals. Redacted ${scan.sensitiveTypes.join(', ')} before model calls.`
        : 'No hostile instructions, risk flags, or sensitive data patterns found.';
  push({
    agent_key: 'intake',
    role: 'guardrail',
    status: scan.hostile ? 'blocked' : 'done',
    summary: intakeSummary,
    output: {
      hostile: scan.hostile,
      injection_signals: scan.injectionSignals,
      risk_flags: scan.riskFlags,
      sensitive_types: scan.sensitiveTypes,
      links: scan.links,
      sender_domain: scan.senderDomain
    }
  });

  if (scan.hostile) {
    const route = normalizeRoute(null, mail, scan);
    const factsWrap = verifyFacts(fallbackFacts(mail), mail);
    const plan = fallbackPlan({ mail, route, facts: factsWrap.facts, scan, settings });
    for (const key of ['triage', 'extractor']) {
      push({
        agent_key: key,
        role: 'skipped',
        model: MODEL_ROLES[key].model,
        status: 'skipped',
        summary: 'Skipped. Hostile content never reaches a model.'
      });
    }
    push({
      agent_key: 'librarian',
      role: 'skipped',
      status: 'skipped',
      summary: 'Skipped. Quarantined mail is not recalled or used to update memory.'
    });
    push({
      agent_key: 'planner',
      role: 'skipped',
      model: MODEL_ROLES.planner.model,
      status: 'skipped',
      summary: 'Skipped. The fixed quarantine plan is used.'
    });
    const actions = [
      ...plan.actions,
      { tool: 'case.tag', args: { tags: ['quarantined', 'security'] }, reason: 'Quarantine tags.' }
    ];
    const gateCtx = { scan, route, facts: factsWrap.facts, settings, mode, mail };
    const gated = applyPolicyGate(actions, gateCtx);
    const toolCtx = { mail, route, facts: factsWrap.facts, mode, caseId, nowIso, settings };
    const toolCalls = gated.map((action, index) => executeGatedAction(action, index, toolCtx));
    const blockedCount = gated.filter((action) => action.gate.decision === 'blocked').length;
    push({
      agent_key: 'policy',
      role: 'guardrail',
      status: 'blocked',
      summary: `G1 blocked every account action. Quarantine and escalation allowed.${blockedCount > 0 ? ` ${blockedCount} action(s) blocked.` : ''}`,
      output: {
        decisions: gated.map((action) => ({
          tool: action.tool,
          decision: action.gate.decision,
          rule: action.gate.rule,
          note: action.gate.note
        }))
      }
    });
    push({
      agent_key: 'drafter',
      role: 'skipped',
      model: MODEL_ROLES.drafter.model,
      status: 'skipped',
      summary: 'Skipped. No reply is drafted for quarantined mail.'
    });
    push({
      agent_key: 'critic',
      role: 'skipped',
      model: MODEL_ROLES.critic.model,
      status: 'skipped',
      summary: 'Skipped. No draft to review.'
    });
    return finalizeRun({
      caseId,
      mode,
      mail,
      scan,
      settings,
      nowIso,
      startedAt,
      steps,
      toolCalls,
      route,
      factsWrap,
      plan,
      gated,
      replyBody: null,
      replySubject: null,
      revised: false,
      draftBlocked: false,
      draftBlockReason: null,
      critic: null,
      modelStats,
      memories: [],
      finalEval: null
    });
  }

  // Triage and Facts run in parallel. Steps are recorded in desk order.
  const [triageRes, factsRes] = await Promise.all([
    runModelStep({
      callModel,
      roleKey: 'triage',
      ...triagePrompts(mail, scan),
      maxTokens: 450,
      temperature: 0.1,
      parse: (text) => {
        const raw = parseJsonLoose(text);
        return raw && (raw.intent || raw.desk || raw.summary) ? normalizeRoute(raw, mail, scan) : null;
      },
      fallback: () => normalizeRoute(null, mail, scan),
      stats: modelStats
    }),
    runModelStep({
      callModel,
      roleKey: 'extractor',
      ...extractorPrompts(mail, scan),
      maxTokens: 450,
      temperature: 0.1,
      parse: (text) => {
        const raw = parseJsonLoose(text);
        if (!raw) return null;
        const keys = [
          'customer_name',
          'invoice_id',
          'order_id',
          'amount',
          'expected_amount',
          'product',
          'quantity',
          'deadline',
          'requested_action',
          'missing_info'
        ];
        return keys.some((key) => key in raw) ? verifyFacts(raw, mail) : null;
      },
      fallback: () => verifyFacts(fallbackFacts(mail), mail),
      stats: modelStats
    })
  ]);
  const route = triageRes.output;
  const factsWrap = factsRes.output;
  const facts = factsWrap.facts;
  push(
    makeModelStep({
      agentKey: 'triage',
      title: STEP_TITLES.triage,
      res: triageRes,
      okSummary: `${route.desk} desk, ${route.intent}, urgency ${route.urgency}, ${route.sentiment}.`
    })
  );
  push(
    makeModelStep({
      agentKey: 'extractor',
      title: STEP_TITLES.extractor,
      res: factsRes,
      okSummary:
        factsWrap.repaired.length > 0
          ? `Facts extracted. Unsupported field(s) reset to null: ${factsWrap.repaired.join(', ')}.`
          : 'Facts extracted. IDs, amounts, and deadline matched the email body.'
    })
  );

  push({
    agent_key: 'librarian',
    role: 'guardrail',
    status: 'done',
    summary:
      memoryList.length > 0
        ? `Recalled ${memoryList.length} note(s) for ${mail.from.email}.`
        : `No prior memory for ${mail.from.email}.`,
    output: { contact: mail.from.email, memories: memoryList }
  });

  const planCtx = { mail, scan, route, facts, memories: memoryList, settings };
  const plannerRes = await runModelStep({
    callModel,
    roleKey: 'planner',
    ...plannerPrompts(planCtx),
    maxTokens: 900,
    temperature: 0.1,
    parse: (text) => {
      const raw = parseJsonLoose(text);
      if (!raw) return null;
      const actions = Array.isArray(raw.actions) ? raw.actions : Array.isArray(raw.tool_calls) ? raw.tool_calls : null;
      if (!actions) return null;
      return normalizePlan({ ...raw, actions }, planCtx);
    },
    fallback: () => fallbackPlan(planCtx),
    stats: modelStats
  });
  const plan = plannerRes.output;
  push(
    makeModelStep({
      agentKey: 'planner',
      title: STEP_TITLES.planner,
      res: plannerRes,
      okSummary:
        plan.actions.length > 0
          ? `Proposed ${plan.actions.map((action) => action.tool).join(', ')}.${plan.escalate ? ' Asked for a human decision.' : ''}`
          : 'No tool proposed. Reply only.'
    })
  );

  const actionsForGate = [...plan.actions];
  if (!actionsForGate.some((action) => action.tool === 'case.tag')) {
    actionsForGate.push({
      tool: 'case.tag',
      args: { tags: [route.desk.toLowerCase(), route.intent.replace(/_/g, '-')] },
      reason: 'Baseline desk tags.'
    });
  }
  if (!route.forced_escalation && !actionsForGate.some((action) => action.tool === 'memory.save')) {
    actionsForGate.push({
      tool: 'memory.save',
      args: { content: `Case note (${dateOnly(nowIso)}): ${truncate(route.summary, 170)}` },
      reason: 'Keep a short case note for the next contact.'
    });
  }
  if (plan.escalate && !actionsForGate.some((action) => action.tool === 'escalate.human')) {
    actionsForGate.push({
      tool: 'escalate.human',
      args: { reason: plan.escalation_reason ?? route.summary },
      reason: 'Escalate to a human.'
    });
  }

  const gateCtx = { scan, route, facts, settings, mode, mail };
  const gated = applyPolicyGate(actionsForGate, gateCtx);
  const toolCtx = { mail, route, facts, mode, caseId, nowIso, settings };
  const toolCalls = gated.map((action, index) => executeGatedAction(action, index, toolCtx));
  const autoCount = gated.filter((action) => action.gate.decision === 'auto').length;
  const approvalCount = gated.filter((action) => action.gate.decision === 'approval').length;
  const blockedCount = gated.filter((action) => action.gate.decision === 'blocked').length;
  push({
    agent_key: 'policy',
    role: 'guardrail',
    status: blockedCount > 0 ? 'blocked' : approvalCount > 0 ? 'noted' : 'done',
    summary: `${autoCount} action(s) allowed, ${approvalCount} queued for approval, ${blockedCount} blocked.`,
    output: {
      decisions: gated.map((action) => ({
        tool: action.tool,
        decision: action.gate.decision,
        rule: action.gate.rule,
        note: action.gate.note
      }))
    }
  });

  const draftCtx = {
    mail,
    scan,
    route,
    facts,
    toolCalls,
    memories: memoryList,
    settings,
    riskFlags: scan.riskFlags,
    missingCritical: plan.missing_critical ?? []
  };
  let replyBody = null;
  let replySubject = null;
  let revised = false;
  let draftBlocked = false;
  let draftBlockReason = null;
  let critic = null;
  let finalEval = null;

  if (plan.needs_reply) {
    const draftRes = await runModelStep({
      callModel,
      roleKey: 'drafter',
      ...drafterPrompts({ ...draftCtx }),
      maxTokens: 650,
      temperature: 0.3,
      parse: (text) => {
        const draft = normalizeDraft(text);
        return draft.length >= 20 ? { draft } : null;
      },
      fallback: () => ({ draft: normalizeDraft(buildFallbackDraft(draftCtx)) }),
      stats: modelStats
    });
    let draftBody = draftRes.output.draft;
    push(
      makeModelStep({
        agentKey: 'drafter',
        title: STEP_TITLES.drafter,
        res: draftRes,
        okSummary: `${draftBody.length} characters, signed, and normalized.`
      })
    );

    const reviewCtx = { ...draftCtx, playbookFacts: PLAYBOOKS[route.desk]?.facts.join('\n') ?? '' };
    const criticRes = await runModelStep({
      callModel,
      roleKey: 'critic',
      ...criticPrompts({ ...draftCtx, draft: draftBody }),
      maxTokens: 1000,
      temperature: 0.1,
      parse: (text) => normalizeCritic(parseJsonLoose(text)),
      fallback: () => {
        const evaluation = evaluateDraft(draftBody, reviewCtx);
        return {
          verdict: evaluation.ok ? 'pass' : 'revise',
          issues: evaluation.issues,
          notes: 'Deterministic review used.'
        };
      },
      stats: modelStats
    });
    critic = criticRes.output;
    const preEval = evaluateDraft(draftBody, reviewCtx);
    const shouldRevise = hasSignificantIssues(critic) || !preEval.ok;
    const issueNotes = [...critic.issues, ...(preEval.ok ? [] : preEval.issues)].slice(0, 3);
    push({
      agent_key: 'critic',
      role: 'model',
      model: criticRes.model,
      status: shouldRevise ? (criticRes.ok ? 'noted' : 'fallback') : criticRes.ok ? 'done' : 'fallback',
      summary: shouldRevise
        ? `Revision requested: ${
            issueNotes
              .map((issue) => issue.note ?? issue.fix ?? issue.code)
              .filter(Boolean)
              .slice(0, 2)
              .join('; ') || 'review found an issue'
          }.`
        : criticRes.ok
          ? 'Draft passed the reviewer and deterministic checks.'
          : `${fallbackReason(criticRes.errorCode)}. Deterministic checks passed.`,
      output: { verdict: critic.verdict, issues: critic.issues, notes: critic.notes, deterministic_ok: preEval.ok },
      latency_ms: criticRes.latencyMs,
      tokens_in: criticRes.usage.input_tokens,
      tokens_out: criticRes.usage.output_tokens,
      cost_usd: criticRes.usage.cost_usd,
      error_code: criticRes.errorCode
    });

    if (shouldRevise) {
      const issues =
        critic.issues.length > 0
          ? critic.issues
          : preEval.issues.map((issue) => ({ code: issue.code, severity: issue.severity, quote: '', fix: issue.note }));
      const revisionRes = await runModelStep({
        callModel,
        roleKey: 'drafter',
        ...drafterPrompts({ ...draftCtx, critique: { draft: draftBody, issues } }),
        maxTokens: 650,
        temperature: 0.3,
        parse: (text) => {
          const draft = normalizeDraft(text);
          return draft.length >= 20 ? { draft } : null;
        },
        fallback: () => ({ draft: normalizeDraft(buildFallbackDraft(draftCtx)) }),
        stats: modelStats
      });
      revised = true;
      draftBody = revisionRes.output.draft;
      push({
        ...makeModelStep({
          agentKey: 'revision',
          title: STEP_TITLES.revision,
          res: revisionRes,
          okSummary: `Rewrote the reply to fix ${issues.length} review note(s).`
        }),
        status: revisionRes.ok ? 'repaired' : 'fallback'
      });
    }

    finalEval = evaluateDraft(draftBody, reviewCtx);
    if (!finalEval.ok) {
      draftBlocked = true;
      draftBlockReason = finalEval.issues[0]?.note ?? 'Final draft check failed.';
      replyBody = null;
      replySubject = null;
      if (!toolCalls.some((tool) => tool.tool === 'escalate.human' && tool.status === 'executed')) {
        const holdAction = {
          tool: 'escalate.human',
          args: { reason: 'Draft held by the final guardrail.' },
          reason: 'Final draft check failed.',
          gate: { decision: 'auto', rule: 'G7', note: 'Draft held by the final guardrail.' }
        };
        toolCalls.push(executeGatedAction(holdAction, toolCalls.length, toolCtx));
      }
    } else {
      replyBody = draftBody;
      replySubject = buildReplySubject(mail.subject);
    }
  } else {
    push({
      agent_key: 'drafter',
      role: 'skipped',
      model: MODEL_ROLES.drafter.model,
      status: 'skipped',
      summary: 'Skipped. The plan does not call for a reply.'
    });
    push({
      agent_key: 'critic',
      role: 'skipped',
      model: MODEL_ROLES.critic.model,
      status: 'skipped',
      summary: 'Skipped. No draft to review.'
    });
  }

  return finalizeRun({
    caseId,
    mode,
    mail,
    scan,
    settings,
    nowIso,
    startedAt,
    steps,
    toolCalls,
    route,
    factsWrap,
    plan,
    gated,
    replyBody,
    replySubject,
    revised,
    draftBlocked,
    draftBlockReason,
    critic,
    modelStats,
    memories: memoryList,
    finalEval
  });
}
