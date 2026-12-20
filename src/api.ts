import type {
  CaseRecord,
  DeskResponse,
  LiveSyncResponse,
  PlaybooksResponse,
  SeedResponse,
  Settings,
  ShieldResult
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  issues?: Array<{ code?: string; severity?: string; note?: string }>;

  constructor(
    status: number,
    code: string,
    message: string,
    issues?: Array<{ code?: string; severity?: string; note?: string }>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {})
      }
    });
  } catch {
    throw new ApiError(
      0,
      'network_error',
      'Could not reach the Mailtrail server. Check your connection and try again.'
    );
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error ?? 'request_failed',
      data?.message ?? 'The request did not complete. Try again.',
      data?.issues
    );
  }
  return data as T;
}

export const api = {
  desk: () => request<DeskResponse>('/api/desk'),
  seed: () => request<SeedResponse>('/api/seed', { method: 'POST' }),
  getCase: (id: string) => request<CaseRecord>(`/api/cases/${encodeURIComponent(id)}`),
  decide: (id: string, body: { decision: 'approve' | 'reject'; text?: string }) =>
    request<{ case: CaseRecord }>(`/api/cases/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  rerun: (id: string) =>
    request<{ case: CaseRecord; remaining: number }>(`/api/cases/${encodeURIComponent(id)}/rerun`, { method: 'POST' }),
  liveSync: () => request<LiveSyncResponse>('/api/live/sync', { method: 'POST' }),
  playbooks: () => request<PlaybooksResponse>('/api/playbooks'),
  saveSettings: (body: Settings) =>
    request<{ settings: Settings }>('/api/settings', { method: 'POST', body: JSON.stringify(body) }),
  shieldTest: (body: { text: string; subject?: string }) =>
    request<ShieldResult>('/api/guardrails/test', { method: 'POST', body: JSON.stringify(body) })
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Try again.';
}
