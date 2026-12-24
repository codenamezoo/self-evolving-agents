// The chief: takes a request, decides who does what, runs the steps, and answers.
// It is the only caller of modules (invariant 1) and the only one that turns their results into
// words for the user (through the exit door).
//
// Public interface (the window uses only this):
//   submit({ text, origin })   -> job view          start a request
//   get(id)                    -> job view | null
//   list({ limit })            -> job views, newest first
//   answer(id, value)          -> job view          reply to a job's question (status needs_input)
//   notifications({ after })   -> [{ id, ts, module, text, lang }]
//   notify({ module, message }) (modules reach this through ctx.notify)
//
// A job view is what the user may see: every text in it has already passed the exit door.
//   { id, text, origin, status: queued|running|needs_input|done|failed, createdAt, updatedAt,
//     answer?: { text, lang, needsTranslation }, question?: { text, choices: [{ value, text }] },
//     error?: { text }, notices?: [text], steps: [{ capability, status }], evidence: [{ kind, ref, title? }],
//     trace: [{ at, who, what, ...}] }
//   notices: how the job was done when the user should know (e.g. the stand-in model answered).
//   steps: the whole plan as soon as it is made (status waiting until a step runs).
//   trace: the minutes — who (chief or a module name) did what, when: gather · brief { chars } · plan ·
//     planned { steps: [{ who, capability }] } · plan_failed · step { capability } ·
//     step_end { capability, status } · ask · resume · answer. Names and counts only, no content.

import crypto from 'node:crypto';

export const JOB_STATUSES = ['queued', 'running', 'needs_input', 'done', 'failed'];

// How much of the conversation a new request sees: the last few turns of the last hour.
const CONVERSATION_TURNS = 6;
const CONVERSATION_MINUTES = 60;
const clipTurn = (s, n) => {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

// A typed answer to a question with choices ("응, 다 지워" to yes / no): the choice it names, or null.
// The value or the shown text of a choice, or a plain yes / no word when the choices are yes and no.
const YES = /^\s*(응|어|네|예|그래|좋아|맞아|ㅇㅇ|ㅇㅋ|오케이|yes|yeah|yep|ok|okay|sure|y)(?![a-z])/i;
const NO = /^\s*(아니|아뇨|노|싫어|ㄴㄴ|no|nope|n)(?![a-z])/i;
export function matchChoice(choices, value, textOf = (m) => m) {
  const v = String(value ?? '').trim();
  const exact = choices.find((c) => c.value === v);
  if (exact) return exact.value;
  const low = v.toLowerCase();
  const byText = choices.find((c) => {
    const t = c.message ? textOf(c.message) : c.text;
    return String((t && t.text) || t || '').trim().toLowerCase() === low || String(c.value).toLowerCase() === low;
  });
  if (byText) return byText.value;
  const yes = choices.find((c) => /^(yes|ok|confirm|true)$/i.test(c.value));
  const no = choices.find((c) => /^(no|cancel|false)$/i.test(c.value));
  if (yes && no) {
    if (YES.test(v) && !NO.test(v)) return yes.value;
    if (NO.test(v)) return no.value;
  }
  return null;
}

export class Chief {
  // runner: async (job, chief) => void — does the work and sets job fields (see process()).
  constructor({ exit, ledger, queue, runner, now = () => new Date() }) {
    this.exit = exit;
    this.ledger = ledger;
    this.queue = queue;
    this.runner = runner;
    this.now = now;
    this.jobs = new Map();
    this.notes = [];
    this.noteSeq = 0;
    this.onNote = null; // also sends each line elsewhere (the phone); its failure never stops a note
  }

  // The conversation so far: the person's recent requests in this run and what was answered, oldest
  // first. Only their own requests (never background work), only recent ones, each clipped.
  recentTurns() {
    // A new conversation (the person pressed New chat) starts the count again.
    // New chat is a place in the order of requests, not a time: a request in the same millisecond
    // as the button belongs after it (D-966: a +1 ms boundary dropped it, one test run in three).
    const since = this.now().getTime() - CONVERSATION_MINUTES * 60 * 1000;
    const after = this.conversationAfter || 0;
    const said = (job) => {
      try {
        if (job.answer) return job.answer.text !== undefined ? job.answer.text : this.exit.message(job.answer).text;
        if (job.question) return this.exit.message(job.question.message).text;
        if (job.error) return this.exit.message(job.error).text;
      } catch {
        return '';
      }
      return '';
    };
    return [...this.jobs.values()]
      .filter((j) => j.origin === 'user' && (j.seq || 0) > after && Date.parse(j.createdAt) >= since && ['done', 'failed', 'needs_input'].includes(j.status))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .slice(-CONVERSATION_TURNS)
      .map((j) => ({ user: clipTurn(j.text, 600), assistant: clipTurn(said(j), 1500) }));
  }

  // The person starts a new conversation: earlier turns no longer go with new requests.
  newConversation() {
    this.conversationAfter = this.seq || 0;
    this.ledger.append('chief.new_conversation', {});
  }

  // Jobs that would be cut by a restart (the original checked "no session in progress" before a rebuild).
  busy() {
    return [...this.jobs.values()].some((j) => j.status === 'queued' || j.status === 'running');
  }

  submit({ text, origin = 'user' } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw Object.assign(new Error('empty request'), { key: 'chief.empty_request' });
    if (this.closing) throw Object.assign(new Error('restarting'), { key: 'chief.restarting' });
    if (origin !== 'user' && origin !== 'background') throw new Error('origin must be user or background');
    const ts = this.now().toISOString();
    this.seq = (this.seq || 0) + 1;
    const job = {
      seq: this.seq,
      id: crypto.randomUUID(),
      text: text.trim(),
      origin,
      status: 'queued',
      createdAt: ts,
      updatedAt: ts,
      steps: [],
      evidence: [],
      answer: null, // { key, params } or { text, lang }
      question: null, // { message, choices, resume }
      error: null, // { key, params }
      pendingAnswer: null,
      route: {}, // model route for this job (ModelSlot keeps one job on one model)
      context: origin === 'user' ? this.recentTurns() : [], // the conversation before this request
      notices: [], // messages about how the job was done, e.g. the stand-in model answered
    };
    this.jobs.set(job.id, job);
    this.ledger.append('chief.job', { job: job.id, origin, status: 'queued' });
    this.schedule(job);
    return this.view(job);
  }

  schedule(job) {
    job.done = this.queue.push('chief', () => this.process(job));
  }

  async process(job) {
    this.setStatus(job, 'running');
    try {
      await this.runner(job, this);
      if (job.status === 'running') this.setStatus(job, job.error ? 'failed' : 'done');
    } catch (e) {
      let error = e.key ? { key: e.key, params: e.params || {} } : { key: 'chief.failed', params: { reason: String(e.message).slice(0, 200) } };
      // Checked here, once: a message that cannot be rendered must not break every later view of the job list.
      try {
        this.exit.message(error);
      } catch (bad) {
        error = { key: 'chief.failed', params: { reason: `${error.key}: ${String(bad.message).slice(0, 200)}` } };
      }
      job.error = error;
      this.setStatus(job, 'failed');
      // A crash (no message key of its own) is what self-repair may notice; a module's deliberate
      // refusal or a budget stop is not a defect and is not counted.
      if (!e.key) this.ledger.append('chief.crash', { job: job.id, reason: String(e.message).slice(0, 300) });
    }
  }

  setStatus(job, status) {
    job.status = status;
    job.updatedAt = this.now().toISOString();
    this.ledger.append('chief.job', { job: job.id, status });
  }

  // Called by the runner when a module needs the user. The runner stops; answer() resumes it.
  ask(job, question) {
    job.question = question;
    this.setStatus(job, 'needs_input');
  }

  answer(id, value) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.status !== 'needs_input') throw Object.assign(new Error('no question open'), { key: 'chief.no_question' });
    const choices = job.question.choices || [];
    if (choices.length) {
      const picked = matchChoice(choices, value, (m) => this.exit.message(m));
      if (picked === null) throw Object.assign(new Error('not one of the choices'), { key: 'chief.bad_choice' });
      value = picked;
    }
    if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error('empty answer'), { key: 'chief.empty_request' });
    job.pendingAnswer = value;
    job.question = null;
    this.ledger.append('chief.answer', { job: id });
    this.setStatus(job, 'queued');
    this.schedule(job);
    return this.view(job);
  }

  get(id) {
    const job = this.jobs.get(id);
    return job ? this.view(job) : null;
  }

  list({ limit = 50 } = {}) {
    return [...this.jobs.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit).map((j) => this.view(j));
  }

  notify({ module, message }) {
    const m = this.exit.message(message);
    const note = { id: ++this.noteSeq, ts: this.now().toISOString(), module, text: m.text, lang: m.lang };
    this.notes.push(note);
    if (this.notes.length > 500) this.notes.shift();
    this.ledger.append('chief.notify', { module, note: note.id });
    if (this.onNote) Promise.resolve().then(() => this.onNote(note)).catch(() => {});
    return note;
  }

  notifications({ after = 0 } = {}) {
    return this.notes.filter((n) => n.id > after);
  }

  view(job) {
    const say = (msg) => (msg ? this.exit.message(msg) : null);
    const v = {
      id: job.id,
      text: job.text,
      origin: job.origin,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      steps: job.steps.map((s) => ({ capability: s.capability, status: s.status })),
      evidence: job.evidence.map((e) => ({ kind: e.kind, ref: e.ref, ...(e.title ? { title: e.title } : {}) })),
      trace: (job.trace || []).map((e) => ({ ...e, ...(e.steps ? { steps: e.steps.map((s) => ({ ...s })) } : {}) })),
    };
    if (job.notices && job.notices.length) v.notices = job.notices.map((n) => say(n).text);
    if (job.answer) v.answer = say(job.answer);
    if (job.error) v.error = { text: say(job.error).text };
    if (job.question) {
      v.question = {
        text: say(job.question.message).text,
        choices: (job.question.choices || []).map((c) => ({ value: c.value, text: say(c.message).text })),
      };
    }
    return v;
  }
}
