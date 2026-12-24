// Anthropic Messages API (REST, no SDK). The key comes from the personal folder or the environment.

const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const VERSION = '2023-06-01';

// A model that never answers must not hold up every later request. Long, for slow local models.
const CALL_MS = 15 * 60 * 1000;

export class AnthropicModel {
  constructor({ model, key, fetchImpl = globalThis.fetch }) {
    this.model = model;
    this.key = key || '';
    this.fetch = fetchImpl;
  }

  async generate({ system = '', prompt, json = false, parts, marks }) {
    if (!this.key) {
      const e = new Error('no model key');
      e.key = 'model.no_key';
      throw e;
    }
    let systemText = system || '';
    if (json) systemText = systemText ? `${systemText}\nAnswer with JSON only.` : 'Answer with JSON only.';
    const body = {
      model: this.model,
      max_tokens: 8192,
      messages: [{ role: 'user', content: userContent(prompt, parts, marks) }],
    };
    // The system text is the same on every call of a kind: kept in the cache (read back at a tenth).
    if (systemText) body.system = [{ type: 'text', text: systemText, cache_control: { type: 'ephemeral' } }];
    let res;
    try {
      res = await this.fetch(ENDPOINT, {
        method: 'POST',
        redirect: 'error', // a redirect would carry the key to another address
        signal: AbortSignal.timeout(CALL_MS),
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.key,
          'anthropic-version': VERSION,
        },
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
    if (data.stop_reason === 'max_tokens') throw stopped('the answer was cut off at the output limit');
    if (data.stop_reason === 'refusal') throw stopped('the model declined to answer');
    const text = (data.content || [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text || '')
      .join('');
    const u = data.usage || {};
    const cached = u.cache_read_input_tokens || 0;
    return {
      text,
      model: this.model,
      // Written to the cache costs a little more than fresh input; counted as input.
      usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0, ...(cached ? { cached } : {}) },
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

// The prompt as blocks: the cache is read back only at block edges, so each piece is its own block and
// the marked ones carry a cache mark (the API takes four marks; the system text has one).
export function userContent(prompt, parts, marks) {
  if (!Array.isArray(parts) || !Array.isArray(marks) || !marks.length) return prompt;
  const blocks = parts.map((text) => ({ type: 'text', text }));
  for (const i of marks.slice(-3)) if (blocks[i]) blocks[i].cache_control = { type: 'ephemeral' };
  return blocks.filter((b) => b.text);
}
