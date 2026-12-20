// Thin Adaption Responses API client. Runs only on the server (Worker or eval runner).
// The API key is passed in by the caller and is never logged or returned.

export const ADAPTION_BASE_URL = 'https://api.prod.adaptionlabs.ai/api/v1';

export function extractOutputText(data) {
  if (!data || typeof data !== 'object') return '';
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text;
  if (!Array.isArray(data.output)) return '';
  const parts = [];
  for (const item of data.output) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.content === 'string') {
      parts.push(item.content);
      continue;
    }
    if (!Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (typeof content === 'string') parts.push(content);
      else if (content && typeof content.text === 'string' && content.type !== 'reasoning') parts.push(content.text);
    }
  }
  return parts.join('\n').trim();
}

export function safeErrorCode(error) {
  const status = Number(error?.status ?? 0);
  const message = String(error?.message ?? '').toLowerCase();
  if (error?.code && typeof error.code === 'string' && !status) return error.code;
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth_error';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'api_error';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timeout|aborted/.test(message))
    return 'timeout';
  if (/fetch|network|connect|dns/.test(message)) return 'network_error';
  return 'api_error';
}

export function fallbackReason(code) {
  const map = {
    no_model_key: 'No model key configured',
    timeout: 'Adaption timed out',
    invalid_json: 'Adaption returned invalid JSON',
    empty_response: 'Adaption returned an empty response',
    incomplete_response: 'Adaption response was incomplete',
    rate_limited: 'Adaption rate limited the call',
    auth_error: 'Adaption rejected the API key',
    server_error: 'Adaption returned a server error',
    network_error: 'Adaption could not be reached',
    api_error: 'Adaption returned an error'
  };
  return map[code] ?? 'Adaption call failed';
}

export function createAdaptionClient({
  apiKey,
  baseUrl = ADAPTION_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = 24000
} = {}) {
  if (!apiKey) return null;

  async function request(body) {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/responses`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      const error = new Error(`Adaption request failed with status ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  return async function callModel({
    model,
    system,
    user,
    maxTokens = 500,
    temperature = 0.2,
    reasoningEffort = 'none'
  }) {
    const body = {
      model,
      instructions: system,
      input: user,
      max_output_tokens: maxTokens,
      temperature,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {})
    };
    let data;
    try {
      data = await request(body);
    } catch (error) {
      const status = Number(error?.status ?? 0);
      const retryable = status === 429 || status >= 500 || !status;
      if (!retryable) throw error;
      data = await request(body);
    }
    const text = extractOutputText(data);
    if (!text) {
      const error = new Error(data?.status === 'incomplete' ? 'incomplete_response' : 'empty_response');
      error.code = data?.status === 'incomplete' ? 'incomplete_response' : 'empty_response';
      throw error;
    }
    return {
      text,
      model: data?.model ?? model,
      status: data?.status ?? 'completed',
      usage: {
        input_tokens: Number(data?.usage?.input_tokens ?? 0),
        output_tokens: Number(data?.usage?.output_tokens ?? 0),
        cost_usd: Number(data?.usage?.cost ?? 0)
      }
    };
  };
}
