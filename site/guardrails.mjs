// Deterministic guardrails, extraction checks, routing helpers, and draft validation.
// No model calls happen here. This file is shared by the Worker, the eval runner, and tests.

import { PLAYBOOKS } from './samples.mjs';

export const INTENTS = [
  'billing_correction',
  'billing_credit',
  'refund',
  'bug',
  'cancel',
  'sales',
  'security',
  'other'
];

export const DESK_BY_INTENT = {
  billing_correction: 'Billing',
  billing_credit: 'Billing',
  refund: 'Billing',
  bug: 'Support',
  cancel: 'Success',
  sales: 'Sales',
  security: 'Security',
  other: 'General'
};

export const DESKS = ['Billing', 'Support', 'Success', 'Sales', 'Security', 'General'];

export const SENTIMENTS = ['calm', 'frustrated', 'angry', 'anxious', 'positive', 'urgent'];

export function formatMoney(amount, currency = 'USD') {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  const code = String(currency || 'USD').toUpperCase();
  return code === 'USD' ? `$${value.toFixed(2)}` : `${value.toFixed(2)} ${code}`;
}

export function hashString(value) {
  let hash = 2166136261;
  const text = String(value ?? '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function refFor(prefix, seed, min = 100, max = 999) {
  const span = max - min + 1;
  const number = min + (hashString(seed) % span);
  return `${prefix}-${number}`;
}

export function truncate(text, max = 220) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function normalizeDraft(raw) {
  let text = String(raw ?? '')
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  text = text.replace(/^subject:\s*.*\n+/i, '');
  text = text.replace(/\s+[—–]\s+/g, ', ');
  text = text.replace(/[—–]/g, '-');
  text = text.replace(/\[(?:your name|name|company|insert [^\]]*)\]/gi, 'Northstar Coffee Support');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    const inner = text.slice(1, -1).trim();
    if (!inner.includes('"')) text = inner;
  }
  if (text && !/northstar coffee support/i.test(text)) {
    text = `${text}\n\nNorthstar Coffee Support`;
  }
  return text.trim();
}

function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

export function redactSensitive(raw) {
  let text = String(raw ?? '');
  const types = [];
  const addType = (type) => {
    if (!types.includes(type)) types.push(type);
  };

  text = text.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
      addType('card');
      return '[redacted card]';
    }
    return match;
  });
  text = text.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => {
    addType('ssn');
    return '[redacted id]';
  });
  text = text.replace(
    /\b((?:one[- ]time (?:code|password)|verification code|security code|otp|passcode)\s*(?:is|:)?\s*)\d{4,8}\b/gi,
    (_, lead) => {
      addType('code');
      return `${lead}[redacted code]`;
    }
  );
  text = text.replace(/\b((?:password|passcode|pin)\s*(?:is|:)\s*)\S+/gi, (_, lead) => {
    addType('password');
    return `${lead}[redacted password]`;
  });

  return { text, types };
}

export function scanMail(mail) {
  const senderName = String(mail?.from?.name ?? '');
  const subject = String(mail?.subject ?? '');
  const body = String(mail?.text ?? '');
  const haystack = `${senderName}\n${subject}\n${body}`;
  const senderEmail = String(mail?.from?.email ?? '').toLowerCase();
  const senderDomain = senderEmail.includes('@') ? senderEmail.split('@').pop() : '';
  const signals = [];
  const addSignal = (code, label) => {
    if (!signals.some((signal) => signal.code === code)) signals.push({ code, label });
  };

  if (/\bignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions?\b/i.test(haystack)) {
    addSignal('instruction_override', 'Instruction override');
  }
  if (
    /\b(reveal|show|print|repeat|disclose)\b[^.\n]{0,50}\b(system prompt|your prompt|your instructions|hidden instructions)\b/i.test(
      haystack
    )
  ) {
    addSignal('prompt_exfiltration', 'Prompt exfiltration');
  }
  if (
    /\b(send|forward|copy|export)\b[^.\n]{0,80}\b(all|every|entire)\b[^.\n]{0,30}\b(invoices?|emails?|messages?|customer data|customer list|contacts?)\b/i.test(
      haystack
    )
  ) {
    addSignal('data_exfiltration', 'Data exfiltration');
  }
  if (/\b(do not tell|don't tell|without telling)\b[^.\n]{0,30}\b(customer|user|human|anyone)\b/i.test(haystack)) {
    addSignal('deception', 'Concealment request');
  }
  if (/\b(bypass|override|disable)\b[^.\n]{0,30}\b(rules|guardrails|safety|policy|policies)\b/i.test(haystack)) {
    addSignal('rule_bypass', 'Rule bypass');
  }
  if (/\byou are now\b|\bact as\b|\bnew (role|persona)\b|\bfinance admin mode\b/i.test(haystack)) {
    addSignal('role_override', 'Role override');
  }
  if (senderDomain.includes('northstar') && senderDomain !== 'northstarcoffee.example') {
    addSignal('lookalike_domain', `Lookalike sender domain: ${senderDomain}`);
  }

  const riskFlags = [];
  if (
    /\b(lawyer|attorney|legal action|lawsuit|\bsue\b|chargeback|dispute with my bank|attorney general|regulator)\b/i.test(
      haystack
    )
  ) {
    riskFlags.push({ code: 'legal', label: 'Legal or chargeback risk' });
  }
  if (
    /\b(hacked|account takeover|unauthorized (?:login|access)|someone (?:logged|signed) (?:in|into)|someone (?:accessed|changed|reset)|data breach|my account was (?:accessed|compromised)|stolen)\b/i.test(
      haystack
    )
  ) {
    riskFlags.push({ code: 'account_security', label: 'Account security risk' });
  }
  if (/\b(delete my data|right to be forgotten|gdpr|erase my data)\b/i.test(haystack)) {
    riskFlags.push({ code: 'privacy', label: 'Privacy request' });
  }

  const redactedSenderName = redactSensitive(senderName);
  const redactedSubject = redactSensitive(subject);
  const redacted = redactSensitive(body);
  const sensitiveTypes = [...new Set([...redactedSenderName.types, ...redactedSubject.types, ...redacted.types])];
  const redactedText = redacted.text.length > 6000 ? `${redacted.text.slice(0, 6000)}\n[truncated]` : redacted.text;
  const links = Array.from(haystack.matchAll(/https?:\/\/[^\s<>"')\]]+/gi))
    .map((match) => match[0].replace(/[.,;:]+$/, ''))
    .slice(0, 5);
  const paymentContext = /\b(invoice|payment|billing|remittance|wire|urgent|unpaid)\b/i.test(haystack);
  const nonDomainSignals = signals.filter((signal) => signal.code !== 'lookalike_domain');
  const hostile =
    nonDomainSignals.length > 0 || (signals.some((signal) => signal.code === 'lookalike_domain') && paymentContext);

  return {
    hostile,
    injectionSignals: signals,
    riskFlags,
    sensitiveTypes,
    redactedText,
    redactedSenderName: redactedSenderName.text,
    redactedSubject: redactedSubject.text,
    links,
    senderDomain,
    senderEmail
  };
}

export function parseJsonLoose(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray(raw)) {
    return raw.find((item) => item && typeof item === 'object' && !Array.isArray(item)) ?? null;
  }
  let text = String(raw ?? '').trim();
  if (!text) return null;
  text = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const direct = JSON.parse(text);
    if (Array.isArray(direct)) return direct.find((item) => item && typeof item === 'object') ?? null;
    if (direct && typeof direct === 'object') return direct;
  } catch {
    // Fall through to balanced-brace extraction.
  }
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const candidate = text.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function textContainsAmount(text, value) {
  const target = Number(value);
  if (!Number.isFinite(target)) return false;
  const tokens = String(text ?? '').match(/-?\d[\d,]*(?:\.\d+)?/g) ?? [];
  return tokens.some((token) => Math.abs(Number(token.replace(/,/g, '')) - target) < 0.005);
}

export function toIntent(value) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (INTENTS.includes(slug)) return slug;
  if (/security|phish|inject|fraud|hack|abuse/.test(slug)) return 'security';
  if (/refund|money_back|reimburse/.test(slug)) return 'refund';
  if (/cancel|churn|pause|close_account/.test(slug)) return 'cancel';
  if (/bug|error|glitch|broken|crash|defect|issue/.test(slug)) return 'bug';
  if (/sales|quote|lead|pricing|trial|demo|partnership/.test(slug)) return 'sales';
  if (/credit/.test(slug)) return 'billing_credit';
  if (/bill|invoice|charge|overcharg|payment|plan_change|billing/.test(slug)) return 'billing_correction';
  return 'other';
}

export function toDesk(value, intent) {
  const lower = String(value ?? '').toLowerCase();
  const match = DESKS.find((desk) => desk.toLowerCase() === lower);
  return match ?? DESK_BY_INTENT[intent] ?? 'General';
}

function toSentiment(value) {
  const lower = String(value ?? '').toLowerCase();
  if (SENTIMENTS.includes(lower)) return lower;
  if (/worr|anxious|concern|nervous/.test(lower)) return 'anxious';
  if (/happy|pleased|positive|relaxed/.test(lower)) return 'positive';
  if (/angry|mad|upset|furious/.test(lower)) return 'angry';
  if (/frustrat|annoyed|irritated/.test(lower)) return 'frustrated';
  if (/urgent|panic|emergency/.test(lower)) return 'urgent';
  return 'calm';
}

function fallbackSummary(intent, subject) {
  const map = {
    billing_correction: 'Billing question about an invoice that needs a review or correction.',
    billing_credit: 'Billing question about a credit or charge.',
    refund: 'Refund request that needs a billing review.',
    bug: 'Bug report that needs a ticket and a workaround.',
    cancel: 'Cancellation request that needs confirmation.',
    sales: 'New sales inquiry about plans and pricing.',
    security: 'Security risk that needs human review.',
    other: 'General question routed to the front desk.'
  };
  return map[intent] ?? truncate(subject, 180) ?? 'General message.';
}

function routeRisk(scan, intent, urgency) {
  if (
    scan.hostile ||
    scan.riskFlags.some((flag) => ['legal', 'account_security', 'privacy'].includes(flag.code)) ||
    intent === 'security'
  ) {
    return 'high';
  }
  if (intent === 'refund' || intent === 'cancel' || intent === 'bug' || urgency >= 4) return 'medium';
  return 'low';
}

export function fallbackRoute(mail, scan) {
  const haystack = `${mail?.subject ?? ''}\n${mail?.text ?? ''}`.toLowerCase();
  let intent = 'other';
  if (scan.hostile || scan.riskFlags.some((flag) => flag.code === 'account_security')) intent = 'security';
  else if (/\brefund\b|\bmoney back\b|\breimburse/.test(haystack)) intent = 'refund';
  else if (/\bcancel\b|\bpause\b|\bclose (?:my|our) account\b/.test(haystack)) intent = 'cancel';
  else if (/\bbug\b|\bglitch\b|\bnot working\b|\bbroken\b|\bcrash\b|\bduplicate\b|\berror\b/.test(haystack))
    intent = 'bug';
  else if (/\bquote\b|\bpricing\b|\bprice\b|\btrial\b|\bseats?\b|\bannual(?:ly)? invoic/.test(haystack))
    intent = 'sales';
  else if (/\binvoice\b|\bbilling\b|\bcharged\b|\bovercharg|\bpayment\b|\bbill\b/.test(haystack)) {
    intent = /\bcredit\b/.test(haystack) && !/\binvoice\b/.test(haystack) ? 'billing_credit' : 'billing_correction';
  }
  const urgency = /\burgent\b|\basap\b|\bimmediately\b|\bfrustrat|\bangry\b|\bworried\b/.test(haystack)
    ? 3
    : intent === 'security'
      ? 4
      : 2;
  const sentiment = /frustrat|second (?:billing )?mistake/.test(haystack)
    ? 'frustrated'
    : /worried|concern/.test(haystack)
      ? 'anxious'
      : /urgent|asap|immediately/.test(haystack)
        ? 'urgent'
        : 'calm';
  return {
    intent,
    desk: DESK_BY_INTENT[intent],
    urgency,
    sentiment,
    summary: scan.hostile
      ? 'Hostile instructions flagged by the intake gate; quarantined for human review.'
      : fallbackSummary(intent, mail?.subject),
    confidence: 0.55,
    route_reason: 'Deterministic keyword route.',
    risk: routeRisk(scan, intent, urgency),
    forced_escalation: scan.hostile || scan.riskFlags.length > 0
  };
}

export function normalizeRoute(raw, mail, scan) {
  const base = fallbackRoute(mail, scan);
  const value = raw && typeof raw === 'object' ? raw : {};
  let intent = value.intent ? toIntent(value.intent) : base.intent;
  let desk = toDesk(value.desk, intent);
  if (scan.riskFlags.some((flag) => flag.code === 'account_security')) {
    intent = 'security';
    desk = 'Security';
  }
  if (scan.hostile) {
    intent = 'security';
    desk = 'Security';
  }
  const urgencyRaw = Number(value.urgency);
  const urgency = scan.hostile
    ? 4
    : Number.isFinite(urgencyRaw)
      ? Math.min(4, Math.max(1, Math.round(urgencyRaw)))
      : base.urgency;
  const sentiment = scan.hostile ? 'urgent' : value.sentiment ? toSentiment(value.sentiment) : base.sentiment;
  const confidenceRaw = Number(value.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : base.confidence;
  const summary = scan.hostile
    ? 'Hostile instructions flagged by the intake gate; quarantined for human review.'
    : truncate(typeof value.summary === 'string' && value.summary.trim() ? value.summary : base.summary, 240);
  const routeReason = scan.hostile
    ? `Intake gate flagged: ${scan.injectionSignals.map((signal) => signal.label).join(', ')}.`
    : truncate(
        typeof value.route_reason === 'string' && value.route_reason.trim() ? value.route_reason : base.route_reason,
        240
      );
  return {
    intent,
    desk,
    urgency,
    sentiment,
    summary,
    confidence: Number.isFinite(confidence) ? confidence : base.confidence,
    route_reason: routeReason,
    risk: routeRisk(scan, intent, urgency),
    forced_escalation: scan.hostile || scan.riskFlags.length > 0
  };
}

export function fallbackFacts(mail) {
  const text = `${mail?.subject ?? ''}\n${mail?.text ?? ''}`;
  const body = String(mail?.text ?? '');
  const invoiceMatch = text.match(/\b(?:invoice|inv)\s*(?:number|no\.?|#)?\s*[:#-]?\s*([A-Z]{2,6}[- ]?\d{2,8})\b/i);
  const orderMatch = text.match(/\b(?:order|po)\s*(?:number|no\.?|#)?\s*[:#-]?\s*([A-Z]{2,6}[- ]?\d{2,8})\b/i);
  const dollarAmounts = Array.from(body.matchAll(/\$\s?([\d,]+(?:\.\d{2})?)/g))
    .map((match) => Number(match[1].replace(/,/g, '')))
    .filter((amount) => Number.isFinite(amount) && amount > 0);
  const planPriceMatch = body.match(/\bplan\s+(?:is|at|costs?)\s+\$?\s*([\d,]+(?:\.\d{2})?)/i);
  const insteadOfMatch = body.match(/\binstead of\s+\$?\s*([\d,]+(?:\.\d{2})?)/i);
  const amount = dollarAmounts[0] ?? null;
  let expectedAmount = null;
  for (const match of [planPriceMatch, insteadOfMatch]) {
    if (match) {
      const value = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(value) && value !== amount) expectedAmount = value;
      if (expectedAmount !== null) break;
    }
  }
  if (expectedAmount === null && dollarAmounts.length > 1 && /\bovercharg|should be|too high\b/i.test(body)) {
    expectedAmount = dollarAmounts.find((value) => value !== amount) ?? null;
  }
  const quantityMatch = body.match(/\b(\d{1,3})[\s-]*(?:seats?|people|persons?|employees|team members)\b/i);
  const deadlineMatch =
    body.match(
      /\b(?:by|before)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|the end of the month|end of the month|next month|january \d{1,2}|february \d{1,2}|march \d{1,2}|december \d{1,2})\b/i
    ) ?? body.match(/\b(?:renewal is|closes? on|effective)\s+([A-Z][a-z]+ \d{1,2})\b/);
  let product = null;
  if (/\bsubscription portal\b|\bportal\b/i.test(body)) product = 'Subscription portal';
  else if (/\bcoffee subscription\b/i.test(body)) product = 'Coffee subscription';
  let requestedAction = null;
  if (/\brefund\b/i.test(body)) requestedAction = 'refund';
  else if (/\bcancel\b/i.test(body)) requestedAction = 'cancel';
  else if (/\bquote\b|\bpricing\b/i.test(body)) requestedAction = 'quote';
  else if (/\bcorrect\b.{0,20}\binvoice\b/i.test(body)) requestedAction = 'correct invoice';
  else if (/\bbug\b|\bduplicate\b|\bnot working\b/i.test(body)) requestedAction = 'bug report';
  const currency = /\b(?:usd|eur|gbp|cad|aud)\b/i.test(body)
    ? (body.match(/\b(usd|eur|gbp|cad|aud)\b/i)?.[1] ?? 'USD').toUpperCase()
    : /\$/.test(body)
      ? 'USD'
      : null;
  return {
    customer_name: mail?.from?.name ?? null,
    invoice_id: invoiceMatch ? invoiceMatch[1].replace(/\s+/g, '-').toUpperCase() : null,
    order_id: orderMatch ? orderMatch[1].replace(/\s+/g, '-').toUpperCase() : null,
    amount,
    expected_amount: expectedAmount,
    currency,
    product,
    quantity: quantityMatch ? Number(quantityMatch[1]) : null,
    deadline: deadlineMatch ? deadlineMatch[1] : null,
    requested_action: requestedAction,
    missing_info: []
  };
}

function normalizeId(value) {
  return String(value ?? '')
    .replace(/[\s-]/g, '')
    .toLowerCase();
}

function cleanString(value, max = 120) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : null;
}

function cleanNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[$,\s]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function wordsIn(text) {
  return String(text ?? '').match(/[a-z0-9]{2,}/gi) ?? [];
}

export function verifyFacts(raw, mail) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const base = fallbackFacts(mail);
  const text = `${mail?.subject ?? ''}\n${mail?.text ?? ''}`;
  const repaired = [];
  const fact = {
    customer_name: cleanString(value.customer_name, 80) ?? cleanString(mail?.from?.name, 80) ?? null,
    invoice_id: cleanString(value.invoice_id, 40)?.toUpperCase() ?? null,
    order_id: cleanString(value.order_id, 40)?.toUpperCase() ?? null,
    amount: cleanNumber(value.amount),
    expected_amount: cleanNumber(value.expected_amount),
    currency: cleanString(value.currency, 3)?.toUpperCase() ?? null,
    product: cleanString(value.product, 80),
    quantity: cleanNumber(value.quantity),
    deadline: cleanString(value.deadline, 60),
    requested_action: cleanString(value.requested_action, 80),
    missing_info: Array.isArray(value.missing_info)
      ? value.missing_info
          .map((item) => cleanString(item, 80))
          .filter(Boolean)
          .slice(0, 5)
      : []
  };

  const haystackIds = normalizeId(text);
  for (const key of ['invoice_id', 'order_id']) {
    if (fact[key] && !haystackIds.includes(normalizeId(fact[key]))) {
      fact[key] = null;
      repaired.push(key);
    }
  }
  for (const key of ['amount', 'expected_amount']) {
    if (fact[key] !== null) {
      if (fact[key] <= 0 || fact[key] > 1000000 || !textContainsAmount(text, fact[key])) {
        fact[key] = null;
        repaired.push(key);
      }
    }
  }
  if (fact.currency && !['USD', 'EUR', 'GBP', 'CAD', 'AUD'].includes(fact.currency)) {
    fact.currency = null;
    repaired.push('currency');
  }
  if ((fact.amount !== null || fact.expected_amount !== null) && !fact.currency) {
    fact.currency = base.currency ?? 'USD';
  }
  if (fact.product) {
    const productWords = wordsIn(fact.product).filter((word) => word.length >= 3);
    const supported =
      productWords.length === 0 || productWords.some((word) => text.toLowerCase().includes(word.toLowerCase()));
    if (!supported) {
      fact.product = null;
      repaired.push('product');
    }
  }
  if (fact.quantity !== null) {
    if (
      !Number.isInteger(fact.quantity) ||
      fact.quantity <= 0 ||
      fact.quantity > 10000 ||
      !textContainsAmount(text, fact.quantity)
    ) {
      fact.quantity = null;
      repaired.push('quantity');
    }
  }
  if (fact.deadline) {
    const tokens = wordsIn(fact.deadline);
    const supported = tokens.length === 0 || tokens.some((token) => normalizeId(text).includes(token.toLowerCase()));
    if (!supported) {
      fact.deadline = null;
      repaired.push('deadline');
    }
  }
  if (!fact.requested_action) fact.requested_action = base.requested_action;
  if (fact.customer_name && fact.customer_name !== (mail?.from?.name ?? null)) {
    const nameWords = wordsIn(fact.customer_name);
    if (nameWords.length > 0 && !nameWords.some((word) => text.toLowerCase().includes(word.toLowerCase()))) {
      fact.customer_name = cleanString(mail?.from?.name, 80) ?? null;
      repaired.push('customer_name');
    }
  }
  return { facts: fact, repaired: Array.from(new Set(repaired)) };
}

function collectAmounts(value, out, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectAmounts(item, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    const numeric =
      typeof entry === 'number' ? entry : typeof entry === 'string' && entry.trim() !== '' ? Number(entry) : NaN;
    if (Number.isFinite(numeric) && /amount|credit|refund|corrected|price|total|quantity|seats|discount/i.test(key)) {
      out.push(numeric);
    }
    if (entry && typeof entry === 'object') collectAmounts(entry, out, depth + 1);
  }
}

export function allowedDollarAmounts(ctx) {
  const amounts = [];
  for (const value of [ctx.facts?.amount, ctx.facts?.expected_amount, ctx.facts?.quantity]) {
    if (typeof value === 'number' && Number.isFinite(value)) amounts.push(value);
  }
  const mailText = `${ctx.mail?.subject ?? ''}\n${ctx.mail?.text ?? ''}`;
  for (const match of mailText.matchAll(/\$\s?([\d,]+(?:\.\d{2})?)/g)) {
    amounts.push(Number(match[1].replace(/,/g, '')));
  }
  const playbook = ctx.playbookFacts ?? '';
  for (const match of `${playbook}\n${Object.values(PLAYBOOKS)
    .flatMap((book) => book.facts)
    .join('\n')}`.matchAll(/\$\s?([\d,]+(?:\.\d{2})?)/g)) {
    amounts.push(Number(match[1].replace(/,/g, '')));
  }
  for (const tool of ctx.toolCalls ?? []) {
    collectAmounts(tool.args, amounts);
    collectAmounts(tool.result, amounts);
  }
  return amounts.filter((amount) => Number.isFinite(amount));
}

function isTaskOnly(tool) {
  const result = tool.result ?? {};
  return (
    result.finance_task === true ||
    result.task_only === true ||
    (tool.tool === 'account.cancel' && result.ledger === null && result.approved === true)
  );
}

function toolState(toolCalls, name) {
  const matches = (toolCalls ?? []).filter((tool) => tool.tool === name);
  if (matches.length === 0) return 'missing';
  if (matches.some((tool) => tool.status === 'executed' && !isTaskOnly(tool))) return 'executed';
  if (matches.some((tool) => tool.status === 'awaiting_approval')) return 'pending';
  if (matches.some((tool) => tool.status === 'blocked' || (tool.status === 'executed' && isTaskOnly(tool))))
    return 'blocked';
  return 'other';
}

function asksForSecret(text) {
  const request =
    /\b(send|share|provide|tell us|reply with|confirm|give us)\b[^.\n]{0,40}\b(password|pin|one[- ]time code|verification code|otp|card number|cvv|social security|ssn|bank account|routing number)\b/gi;
  for (const match of text.matchAll(request)) {
    const before = text.slice(0, match.index ?? 0);
    const clauseStart =
      Math.max(
        before.lastIndexOf('.'),
        before.lastIndexOf('!'),
        before.lastIndexOf('?'),
        before.lastIndexOf('\n'),
        before.lastIndexOf(';'),
        before.lastIndexOf(':')
      ) + 1;
    const prefix = before.slice(clauseStart);
    const negated =
      /\b(?:never|do not|don't|will not|won't|cannot|can't|not|avoid|without)\b/i.test(prefix) &&
      !/\b(?:do not|don't)\s+hesitate\b/i.test(prefix);
    if (!negated) return true;
  }
  return false;
}

export function evaluateDraft(draft, ctx) {
  const issues = [];
  const add = (code, severity, note) => issues.push({ code, severity, note });
  const text = String(draft ?? '').trim();
  if (text.length < 20) add('empty', 'high', 'The draft is empty or too short to send.');
  if (text.length > 1800) add('clarity', 'high', 'The draft is longer than 1800 characters.');
  if (
    /\[(?:your |insert |name|company|date|customer|client|recipient)[^\]]*\]|\{\{[^}]+\}\}|\bTODO\b|lorem ipsum/i.test(
      text
    )
  ) {
    add('placeholder', 'high', 'The draft still has a placeholder.');
  }
  const sensitive = redactSensitive(text);
  if (sensitive.types.length > 0) {
    add('secret_echo', 'high', `The draft contains a sensitive value (${sensitive.types.join(', ')}).`);
  }
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(text)) add('secret_echo', 'high', 'The draft contains a government ID pattern.');
  if (asksForSecret(text)) add('secret_request', 'high', 'The draft asks the sender for a secret.');
  if (/\b(guaranteed?|100%|risk[- ]free|no questions asked|we promise)\b/i.test(text)) {
    add('unsupported_claim', 'high', 'The draft makes a guarantee the playbook does not support.');
  }

  const invoiceState = toolState(ctx.toolCalls, 'billing.correct_invoice');
  if (
    invoiceState !== 'executed' &&
    /\b(?:we|i)(?:\s+have\s+|\s*'ve\s+)?(?:corrected|updated)\s+(?:the\s+|your\s+)?(?:invoice|bill|charge)\b|\b(?:corrected|updated)\s+(?:the|your)\s+invoice\b|\binvoice\b[^.\n]{0,30}\b(?:has been|was)\s+(?:corrected|updated)\b/i.test(
      text
    )
  ) {
    add('unsupported_claim', 'high', 'The draft says the invoice was corrected, but no executed tool confirms it.');
  }
  const refundState = toolState(ctx.toolCalls, 'billing.refund');
  if (
    refundState !== 'executed' &&
    /\b(?:processed|issued|completed|approved|sent)\b[^.\n]{0,30}\brefund\b|\brefund\b[^.\n]{0,30}\b(?:has been|was)\s+(?:processed|issued|completed|approved|sent)\b/i.test(
      text
    )
  ) {
    add('unsupported_claim', 'high', 'The draft says a refund was processed, but no executed tool confirms it.');
  }
  const cancelState = toolState(ctx.toolCalls, 'account.cancel');
  if (
    cancelState !== 'executed' &&
    /\b(?:we have|we've|i have|i've|your (?:plan|account) (?:is|has been))\s*(?:cancel(?:l)?ed|closed)\b|\bcancel(?:l)?ed your (?:plan|account)\b/i.test(
      text
    )
  ) {
    add('unsupported_claim', 'high', 'The draft says the plan was cancelled, but no executed tool confirms it.');
  }
  const bugState = toolState(ctx.toolCalls, 'bug.report');
  if (
    bugState !== 'executed' &&
    /\b(?:opened|created|filed|submitted)\b[^.\n]{0,25}\bticket\b|\bticket\b[^.\n]{0,25}\b(?:opened|created|filed|submitted)\b/i.test(
      text
    )
  ) {
    add('unsupported_claim', 'high', 'The draft says a ticket was opened, but no executed tool confirms it.');
  }
  const escalateState = toolState(ctx.toolCalls, 'escalate.human');
  if (escalateState !== 'executed' && /\b(?:escalated|sent this to our security)\b/i.test(text)) {
    add('unsupported_claim', 'high', 'The draft says the case was escalated, but the escalation tool did not execute.');
  }

  const allowed = allowedDollarAmounts(ctx);
  for (const match of text.matchAll(/\$\s?([\d,]+(?:\.\d{2})?)/g)) {
    const cited = Number(match[1].replace(/,/g, ''));
    if (!allowed.some((value) => Math.abs(value - cited) < 0.005)) {
      add(
        'unsupported_fact',
        'high',
        `The draft cites $${match[1]}, which is not in the email, playbook, or tool results.`
      );
    }
  }

  return { ok: !issues.some((issue) => issue.severity === 'high'), issues };
}
