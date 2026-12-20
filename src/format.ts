import type { CaseStatus, Signal } from './types';

const INTENT_LABELS: Record<string, string> = {
  billing_correction: 'Invoice correction',
  billing_credit: 'Billing credit',
  refund: 'Refund request',
  bug: 'Bug report',
  cancel: 'Cancellation',
  sales: 'Sales quote',
  security: 'Security',
  other: 'General'
};

export function intentLabel(intent: string): string {
  return INTENT_LABELS[intent] ?? titleCase(intent.replace(/_/g, ' '));
}

export function titleCase(value: string): string {
  return String(value ?? '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function statusLabel(status: CaseStatus | string, approvalState?: string): string {
  if (status === 'awaiting_approval') return 'Needs approval';
  if (status === 'ready') return approvalState === 'approved' ? 'Approved' : 'Ready';
  if (status === 'escalated') return 'Escalated';
  if (status === 'sent') return 'Sent';
  if (status === 'rejected') return 'Rejected';
  return titleCase(status);
}

export function statusTone(status: CaseStatus | string, approvalState?: string): string {
  if (status === 'awaiting_approval') return 'warn';
  if (status === 'ready') return approvalState === 'rejected' ? 'muted' : 'ok';
  if (status === 'escalated') return 'bad';
  if (status === 'sent') return 'info';
  if (status === 'rejected') return 'muted';
  return 'muted';
}

export function verdictTone(verdict: string): string {
  switch (verdict) {
    case 'pass':
    case 'done':
    case 'executed':
    case 'ok':
      return 'ok';
    case 'approval':
    case 'awaiting_approval':
    case 'repaired':
    case 'flag':
      return 'warn';
    case 'block':
    case 'blocked':
    case 'failed':
    case 'quarantine':
      return 'bad';
    default:
      return 'muted';
  }
}

export function verdictLabel(verdict: string): string {
  switch (verdict) {
    case 'pass':
      return 'Pass';
    case 'done':
      return 'Done';
    case 'executed':
      return 'Executed';
    case 'approval':
    case 'awaiting_approval':
      return 'Needs approval';
    case 'repaired':
      return 'Repaired';
    case 'flag':
      return 'Flagged';
    case 'noted':
      return 'Checked';
    case 'block':
    case 'blocked':
      return 'Blocked';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return titleCase(verdict);
  }
}

export function modelModeLabel(mode: string): string {
  if (mode === 'adaption') return 'Adaption models';
  if (mode === 'fallback') return 'Fallback templates';
  if (mode === 'mixed') return 'Models + fallback';
  if (mode === 'blocked') return 'No model call';
  return titleCase(mode);
}

export function modelModeTone(mode: string): string {
  if (mode === 'adaption') return 'ok';
  if (mode === 'fallback' || mode === 'mixed') return 'warn';
  if (mode === 'blocked') return 'bad';
  return 'muted';
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date);
}

export function formatClock(iso: string | Date): string {
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

export function formatMs(ms: number | null | undefined): string {
  const value = Number(ms ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '0 ms';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

export function formatTokens(tokens: number | null | undefined): string {
  const value = Number(tokens ?? 0);
  if (!Number.isFinite(value)) return '0';
  if (value >= 10000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function formatCost(usd: number | null | undefined): string {
  const value = Number(usd ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function formatUsd(amount: unknown): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  return `$${value.toFixed(2)}`;
}

export function signalLabel(signal: Signal | string): string {
  if (typeof signal === 'string') return titleCase(signal);
  return String(signal.label ?? signal.code ?? signal.detail ?? 'Signal');
}

export function humanKey(key: string): string {
  const special: Record<string, string> = {
    order_id: 'Order ID',
    invoice_id: 'Invoice ID',
    ticket_id: 'Ticket ID',
    customer_name: 'Customer',
    customer_email: 'Email',
    expected_amount: 'Expected amount',
    correct_amount: 'Correct amount',
    amount: 'Amount',
    currency: 'Currency',
    deadline: 'Deadline',
    product: 'Product',
    plan: 'Plan',
    seats: 'Seats',
    quantity: 'Quantity',
    company: 'Company',
    summary: 'Summary',
    previous_plan: 'Previous plan',
    requested_plan: 'Requested plan',
    effective_date: 'Effective date',
    renewal_date: 'Renewal date',
    issue: 'Issue'
  };
  if (special[key]) return special[key];
  return titleCase(key);
}

export function displayValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (key === 'currency') return String(value).toUpperCase();
  if (/amount|price|credit|fee|total/i.test(key) && typeof value === 'number') return formatUsd(value);
  if (Array.isArray(value))
    return value.map((item) => (typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function shortAddress(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return email;
  return `${email.slice(0, 1)}${'•'.repeat(3)}${email.slice(at)}`;
}
