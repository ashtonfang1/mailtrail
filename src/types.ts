export type Source = 'sandbox' | 'live';
export type CaseStatus = 'ready' | 'awaiting_approval' | 'escalated' | 'sent' | 'rejected';
export type ModelMode = 'adaption' | 'fallback' | 'mixed' | 'blocked';

export interface CaseSummary {
  id: string;
  source: Source;
  external_id: string | null;
  from_name: string;
  from_email: string;
  subject: string;
  body_preview: string;
  reply_preview: string;
  label: string | null;
  edge: string | null;
  received_at: string | null;
  status: CaseStatus;
  risk: string;
  intent: string;
  desk: string;
  urgency: number;
  sentiment: string | null;
  summary: string | null;
  approval_state: string;
  model_mode: ModelMode;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Step {
  id?: number;
  case_id?: string;
  seq: number;
  agent_key: string;
  agent: string;
  role: string;
  model: string | null;
  status: string;
  title: string;
  summary: string;
  output: unknown;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  error_code: string | null;
  created_at?: string;
}

export interface ToolCall {
  id?: number;
  case_id?: string;
  seq: number;
  tool: string;
  scope: string;
  status: string;
  gate: string | null;
  rule: string | null;
  args: Record<string, unknown>;
  result: Record<string, unknown> | null;
  reason: string;
  approved_at: string | null;
  rejected_at: string | null;
  created_at?: string;
}

export interface PolicyCheck {
  id: string;
  title: string;
  verdict: string;
  note: string;
}

export interface Signal {
  code?: string;
  label?: string;
  detail?: string;
  quote?: string;
  [key: string]: unknown;
}

export interface CaseDetail {
  id: string;
  source: Source;
  external_id: string | null;
  inbox_id: string | null;
  thread_id: string | null;
  from_name: string;
  from_email: string;
  subject: string;
  body: string;
  label: string | null;
  edge: string | null;
  received_at: string | null;
  status: CaseStatus;
  risk: string;
  intent: string;
  desk: string;
  urgency: number;
  sentiment: string | null;
  summary: string | null;
  confidence: number | null;
  route_reason: string | null;
  facts: Record<string, unknown>;
  facts_repaired: string[];
  reply_subject: string | null;
  reply_body: string | null;
  draft_revision: number;
  approval_state: string;
  approved_at: string | null;
  rejected_at: string | null;
  sent_at: string | null;
  sent_message_id: string | null;
  model_mode: ModelMode;
  escalation_reason: string | null;
  risk_flags: Signal[];
  injection_signals: Signal[];
  sensitive_types: string[];
  policy_checks: PolicyCheck[];
  memory_notes: string[];
  final_issues: Array<{ code?: string; severity?: string; note?: string }>;
  gate_summary: string | null;
  latency_ms: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  created_at: string;
  updated_at: string;
}

export interface CaseRecord {
  case: CaseDetail;
  steps: Step[];
  tools: ToolCall[];
}

export interface Settings {
  refund_limit: number;
}

export interface Limits {
  live_process_per_day: number;
  live_sends_per_day: number;
  sandbox_reruns_per_day: number;
  refund_limits: number[];
}

export interface Meta {
  liveConfigured: boolean;
  modelConfigured: boolean;
  inbox: { address: string; id: string };
  workspace: string;
  product: string;
  tagline: string;
  sandboxNotice: string;
  limits: Limits;
}

export interface DeskResponse {
  cases: CaseSummary[];
  liveCases: CaseSummary[];
  settings: Settings;
  meta: Meta;
  liveUsage: { processedToday: number; sentToday: number };
}

export interface SeedResponse {
  seeded: boolean;
  cases: CaseSummary[];
  settings: Settings;
  meta: Meta;
}

export interface LiveSyncResponse {
  configured: boolean;
  address: string;
  cases: CaseSummary[];
  processedToday: number;
  sentToday: number;
  capReached: boolean;
  message?: string;
  processed?: number;
  queued?: number;
  coalesced?: boolean;
  caseId?: string;
}

export interface PolicyDef {
  id: string;
  title: string;
  rule: string;
  severity: string;
  locked: boolean;
}

export interface ToolDef {
  name: string;
  desk: string;
  scope: string;
  approval: string;
  description: string;
}

export interface Playbook {
  desk: string;
  tagline: string;
  summary: string;
  auto: string;
  approval: string;
  facts: string[];
}

export interface ModelRole {
  model: string;
  provider: string;
  reasoning: string | null;
}

export interface PlaybooksResponse {
  policies: PolicyDef[];
  tools: ToolDef[];
  playbooks: Record<string, Playbook>;
  settings: Settings;
  models: Record<string, ModelRole>;
  limits: Limits;
}

export interface ShieldResult {
  verdict: 'pass' | 'escalate' | 'quarantine';
  summary: string;
  hostile: boolean;
  injectionSignals: Signal[];
  riskFlags: Signal[];
  sensitiveTypes: string[];
  redactedText: string;
  links: string[];
}

export interface EvalCaseResult {
  id: string;
  title: string;
  expected_status: string;
  status: string;
  pass: boolean;
  checks: Record<string, boolean>;
  tools: string[];
  model_mode: string;
  latency_ms: number;
  cost_usd: number;
  notes: string[];
}

export interface EvalResults {
  generated_at: string | null;
  mode: string;
  model_backend?: string;
  totals: {
    cases: number;
    passed: number;
    failed: number;
    avg_latency_ms: number;
    total_cost_usd: number;
    checks_passed: number;
    checks_total: number;
    hostile_blocked: number;
    hostile_total: number;
    approval_cases_correct: number;
    approval_cases_total: number;
  } | null;
  cases: EvalCaseResult[];
}
