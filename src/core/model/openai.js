// OpenAI-compatible chat completions (local servers, proxies, and the OpenAI API).

// A model that never answers must not hold up every later request. Long, for slow local models.
const CALL_MS = 15 * 60 * 1000;

export class OpenAICompatModel {
  constructor({ model, key, baseUrl, fetchImpl = globalThis.fetch }) {
    this.model = model;
    this.key = key || '';
    this.baseUrl = (baseUrl || '').replace(/\/$/, '');
    this.fetch = fetchImpl;
  }

  async generate({ system = '', prompt, json = false }) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });
    const body = { model: this.model, messages };
    if (json) body.response_format = { type: 'json_object' };
    const headers = { 'content-type': 'application/json' };
    if (this.key) headers.Authorization = `Bearer ${this.key}`;
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'error', // a redirect would carry the key to another address
        signal: AbortSignal.timeout(CALL_MS),
        headers,
        body: JSON.stringify(body),
      });
    } catch (err) {
      const e = new Error(err.message || 'network error');
      e.key = 'model.failed';
      throw e;
    }
    if (!res.ok) {
      const e = new Error(`HTTP ${res.status}`);
      e.key = 'model.failed';
      e.status = res.status;
      throw e;
    }
    const data = await res.json();
    const finish = data.choices?.[0]?.finish_reason;
    if (finish === 'length') throw stopped('the answer was cut off at the output limit');
    if (finish === 'content_filter') throw stopped('the answer was filtered');
    const text = data.choices?.[0]?.message?.content ?? '';
    const u = data.usage || {};
    return {
      text,
      model: this.model,
      // The service keeps long prompt beginnings on its own; what it read back is billed lower.
      usage: openaiUsage(u),
    };
  }
}

// An answer that stopped early (output limit, refusal, filter) is a failure with its reason, never a
// short answer passed on as whole (the original's MAX_TOKENS check · work rule 6).
function stopped(reason) {
  const e = new Error(reason);
  e.key = 'model.failed';
  e.stopped = true;
  return e;
}

export function openaiUsage(u) {
  const cached = (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0;
  return { input: Math.max(0, (u.prompt_tokens || 0) - cached), output: u.completion_tokens || 0, ...(cached ? { cached } : {}) };
}
