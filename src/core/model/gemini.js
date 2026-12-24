// Gemini provider (REST, no SDK). The key comes from the personal folder or the environment,
// never from the repository.

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

// A model that never answers must not hold up every later request. Long, for slow local models.
const CALL_MS = 15 * 60 * 1000;

export class GeminiModel {
  constructor({ name, apiKey, fetchImpl = globalThis.fetch }) {
    this.name = name;
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }

  async generate({ system, prompt, json }) {
    if (!this.apiKey) {
      const e = new Error('no model key');
      e.key = 'model.no_key';
      throw e;
    }
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (json) body.generationConfig = { responseMimeType: 'application/json' };
    const res = await this.fetch(`${ENDPOINT}/${encodeURIComponent(this.name)}:generateContent`, {
      method: 'POST',
      redirect: 'error', // a redirect would carry the key to another address
      signal: AbortSignal.timeout(CALL_MS),
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const e = new Error(`HTTP ${res.status}`);
      e.key = 'model.failed';
      e.status = res.status;
      throw e;
    }
    const data = await res.json();
    const cand = data.candidates?.[0];
    if (!cand) throw stopped(data.promptFeedback?.blockReason ? `no answer (blocked: ${data.promptFeedback.blockReason})` : 'no answer');
    const finish = String(cand.finishReason || 'STOP').toUpperCase();
    if (finish === 'MAX_TOKENS') throw stopped('the answer was cut off at the output limit');
    if (finish !== 'STOP' && finish !== 'FINISH_REASON_UNSPECIFIED') throw stopped(`the answer stopped early (${finish})`);
    const parts = cand.content?.parts || [];
    const text = parts.map((p) => p.text || '').join('');
    const u = data.usageMetadata || {};
    return {
      text,
      model: this.name,
      // The service keeps long prompt beginnings on its own; what it read back is billed lower.
      usage: geminiUsage(u),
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

export function geminiUsage(u) {
  const cached = u.cachedContentTokenCount || 0;
  return { input: Math.max(0, (u.promptTokenCount || 0) - cached), output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), ...(cached ? { cached } : {}) };
}
