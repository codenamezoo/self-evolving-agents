// Deterministic stand-in model for tests and scenarios. Same input -> same output, always.
//
//   new FakeModel([{ when: 'substring' | /re/ | (req) => bool, reply: 'text' | (req) => 'text' }])
// First matching rule wins. No match -> a fixed echo. Calls are recorded for assertions.

import { estimateTokens } from './slot.js';

export class FakeModel {
  constructor(rules = []) {
    this.rules = rules;
    this.calls = [];
    this.name = 'fake';
  }

  match(rule, req) {
    const w = rule.when;
    if (typeof w === 'string') return req.prompt.includes(w) || req.system.includes(w);
    if (w instanceof RegExp) return w.test(req.prompt);
    if (typeof w === 'function') return Boolean(w(req));
    return false;
  }

  async generate(req) {
    this.calls.push(req);
    const rule = this.rules.find((r) => this.match(r, req));
    let text;
    if (rule) text = typeof rule.reply === 'function' ? await rule.reply(req) : rule.reply; // a reply may be slow (tests of waiting)
    else text = req.json ? JSON.stringify({ echo: req.prompt.slice(0, 40) }) : `FAKE: ${req.prompt.slice(0, 40)}`;
    return {
      text,
      model: 'fake',
      usage: { input: estimateTokens(req.system) + estimateTokens(req.prompt), output: estimateTokens(text) },
    };
  }
}
