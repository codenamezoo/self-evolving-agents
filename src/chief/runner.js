// How the chief does one job:
//   plan (model proposes, code checks, one retry with the errors)
//   -> run the steps in order (inputs of dependent steps filled from earlier results, checked)
//   -> synthesize one answer in the user's language from the results only.
// A step that needs the user stops the job (needs_input); the answer re-plans with it.
// No capability needed, or no usable plan -> a direct answer that says what it cannot know.

import { checkFill, checkPlan, clip, conversationBlock, fillPrompt, planPrompt, renderMenu } from './plan.js';

const LANG_NAME = { en: 'English', ko: 'Korean' };

export const TRACE_MAX = 100;

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "2026-12-12 = Saturday, ..." for every calendar date in a step's output, so no answer computes one.
export function weekdaysIn(text) {
  const seen = new Set();
  for (const m of String(text).matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCMonth() !== +m[2] - 1) continue;
    seen.add(`${m[0]} = ${WEEKDAY[d.getUTCDay()]}`);
    if (seen.size >= 31) break;
  }
  return [...seen].join(', ');
}

// Answers come as {"answer": "..."}: a model's line to itself before the answer ("Banmal, avoid
// peanuts.") leaked into a third of the plain-text answers (D-966). A "notes" field for it tripped the
// main model's safeguard as a request for its reasoning, so the form has the answer only.
// A reply that is not that JSON is used as it is.
export const ANSWER_FORM = '\nReply with JSON only: {"answer": "<the whole answer to the user, markdown allowed>"}.';

export function answerOf(text) {
  const raw = String(text ?? '');
  const t = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const at = t.indexOf('{');
  if (at < 0) return raw;
  try {
    const j = JSON.parse(t.slice(at, t.lastIndexOf('}') + 1));
    if (j && typeof j.answer === 'string' && j.answer.trim()) return j.answer;
  } catch {
    // not the JSON form: the text itself is the answer
  }
  return raw;
}

export function createRunner({ model, host, language, today, clock, say, ledger, facts }) {
  const nowLine = () => (clock ? `\nNow (local): ${clock()}.` : '');
  const factsBlock = (job) => `${facts ? `\n${facts()}` : ''}${job && job.brief ? `\n\n${job.brief}` : ''}`;
  // job.route keeps the whole job on one model: once the stand-in answered, it answers the rest.
  const gen = (job, args) => model.generate({ ...args, origin: job.origin, route: job.route });

  // The minutes of the job, written as it happens, so the window can show who did what (the
  // original's round-table progress): { at, who, what, ...facts } — names and counts, never content.
  function mark(job, who, what, extra = {}) {
    job.trace = job.trace || [];
    if (job.trace.length >= TRACE_MAX) return;
    job.trace.push({ at: Date.now(), who, what, ...extra });
  }

  // Whether the reply kept the form, and sizes only (never the text).
  function formSeen(job, raw) {
    const kept = job.answer.text !== String(raw ?? '');
    if (ledger) ledger.append('chief.answer_form', { job: job.id, kept, answerChars: job.answer.text.length, extraChars: String(raw ?? '').length - job.answer.text.length });
  }

  // What the assistant can do with its tools, for answers that used none ("what can you do?").
  function abilities(caps) {
    if (!caps || !caps.length) return '';
    return `\nThis assistant CAN do these when the user asks for them (each is a tool; this answer used none):\n${caps.map((c) => `- ${c.name}: ${c.summary}`).join('\n')}\nWhen asked what you can do, describe these in plain words (no tool names), not generic chatbot skills.`;
  }

  async function direct(job, lang, note, caps = []) {
    mark(job, 'chief', 'answer');
    const out = await gen(job, {
      system: `You are a personal assistant. Answer in ${LANG_NAME[lang]}. This answer used no tools: You cannot see the user's files, schedule or the web in it; if the request needs them, say the user can ask for that and it will be looked up, and if you do not know, say so plainly.${nowLine()}${abilities(caps)}${factsBlock(job)}${note ? `\nNote: ${note}` : ''}${ANSWER_FORM}`,
      prompt: withConversation(job, job.text),
    });
    job.answer = { text: answerOf(out.text), lang };
    formSeen(job, out.text);
  }

  // The newest message, after the conversation that gives it its meaning.
  function withConversation(job, text, label = '') {
    const convo = conversationBlock(job.context || []);
    if (!convo) return `${label}${text}`;
    return `${convo}\n\n${label || 'User request:\n'}${text}`;
  }

  async function plan(job, caps) {
    const menu = renderMenu(caps);
    let errors = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const out = await gen(job, { prompt: planPrompt({ request: job.text, menu, today: clock ? clock() : today(), answers: job.answers || [], errors, conversation: job.context || [], facts: factsBlock(job).trim() }), json: true });
      const r = checkPlan(out.text, caps);
      if (r.steps) return r.steps;
      errors = r.errors;
    }
    ledger.append('chief.plan_failed', { job: job.id, errors: errors.slice(0, 5) });
    return null;
  }

  async function fill(job, step, cap, results) {
    let errors = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt = fillPrompt({ request: job.text, step, cap, results, conversation: job.context || [] }) + (errors.length ? `\n\nRejected before:\n- ${errors.join('\n- ')}` : '');
      const out = await gen(job, { prompt, json: true });
      const r = checkFill(out.text, cap);
      if (r.input) return r.input;
      errors = r.errors;
    }
    return null;
  }

  async function synthesize(job, lang, results) {
    const blocks = [];
    const sources = [];
    for (const [id, r] of results) {
      const lines = [`Step ${id} ${r.capability}: ${r.status}`];
      if (r.output !== undefined) {
        const json = clip(JSON.stringify(r.output), 6000);
        lines.push(`output: ${json}`);
        const days = weekdaysIn(json);
        if (days) lines.push(`weekdays: ${days}`);
      }
      if (r.gaps && r.gaps.length) lines.push(`missing: ${r.gaps.join('; ')}`);
      if (r.error) lines.push(`problem (tell the user exactly this): ${say(r.error)}`);
      if (r.say) lines.push(`the module's line for the user (say this, keep its meaning): ${say(r.say)}`);
      for (const e of r.evidence || []) {
        sources.push(e);
        lines.push(`source [${sources.length}]: ${e.kind} ${e.ref}${e.quote ? ` — "${clip(e.quote, 300)}"` : ''}`);
      }
      blocks.push(lines.join('\n'));
    }
    mark(job, 'chief', 'answer');
    const out = await gen(job, {
      system: `You are a personal assistant. Write the answer to the user in ${LANG_NAME[lang]}. Use the step results below for facts. If a step failed or something is missing, say so plainly. When the steps found nothing on a point, you may add what you yourself know, in a separate part clearly marked as your own knowledge without a checked source and possibly out of date — never mixed with sourced facts, never presented as found, and never invented specifics (exact prices, dates, model numbers) you are not sure of. Mark facts from sources with [n]. Do not show internal ids, status codes or step names; never promise to do something later unless a step result says it is scheduled. Weekdays are given; do not work them out. Write only what the user should read.${nowLine()}${factsBlock(job)}${ANSWER_FORM}`,
      prompt: `${withConversation(job, job.text, 'User request:\n')}\n\nStep results:\n${blocks.join('\n\n')}`,
    });
    job.answer = { text: answerOf(out.text), lang };
    formSeen(job, out.text);
  }

  return async function run(job, chief) {
    job.route = job.route || {};
    job.notices = job.notices || [];
    try {
      await work(job, chief);
    } finally {
      // Never a silent swap: if the stand-in answered any part of this job, the job says so.
      if (job.route.fallback && !job.notices.some((n) => n.key === 'model.used_fallback')) {
        job.notices.push({ key: 'model.used_fallback', params: { model: job.route.fallback.model || 'unknown', reason: job.route.fallback.reason } });
      }
    }
  };

  async function work(job, chief) {
    const lang = language();
    if (job.pendingAnswer) {
      job.answers = [...(job.answers || []), { question: job.lastQuestion || '', value: job.pendingAnswer }];
      job.pendingAnswer = null;
      job.steps = [];
      job.evidence = [];
      mark(job, 'chief', 'resume');
    }
    const caps = host ? host.runnable() : [];
    // What the modules hold for this request (the person's stored memory), said by code, once per job.
    mark(job, 'chief', 'gather');
    if (host && typeof host.briefList === 'function') {
      const said = await host.briefList(job);
      for (const b of said) mark(job, b.module, 'brief', { chars: b.text.length });
      job.brief = said.map((b) => b.text).join('\n\n');
    } else if (host && typeof host.briefs === 'function') {
      job.brief = await host.briefs(job);
    }
    if (!caps.length) return direct(job, lang);
    mark(job, 'chief', 'plan');
    const steps = await plan(job, caps);
    const moduleOf = (name) => caps.find((c) => c.name === name)?.module || 'chief';
    if (!steps) {
      mark(job, 'chief', 'plan_failed');
      return direct(job, lang, 'Planning failed; answer only what you can without the tools.', caps);
    }
    mark(job, 'chief', 'planned', { steps: steps.map((s) => ({ who: moduleOf(s.capability), capability: s.capability })) });
    if (!steps.length) return direct(job, lang, '', caps);

    // The whole plan is on the job before the first step runs: who will do what, in order.
    const views = steps.map((s) => ({ capability: s.capability, status: 'waiting' }));
    job.steps.push(...views);
    const results = new Map();
    const fromWeb = new Set(); // steps whose input was filled from page text, directly or through another step
    for (const [i, step] of steps.entries()) {
      const view = views[i];
      view.status = 'running';
      const who = moduleOf(step.capability);
      mark(job, who, 'step', { capability: step.capability });
      const cap = caps.find((c) => c.name === step.capability);
      const blocked = step.after.some((id) => !['done', 'partial'].includes(results.get(id)?.status));
      let r;
      if (blocked) {
        r = { status: 'skipped', gaps: ['an earlier step it needs did not finish'] };
      } else {
        const input = step.after.length ? await fill(job, step, cap, results) : step.input;
        const tainted = step.after.some((id) => fromWeb.has(id));
        if (tainted || (host.readsWeb && host.readsWeb(step.capability))) fromWeb.add(step.id);
        r = input ? await host.call(step.capability, input, tainted ? Object.assign(Object.create(job), { fromWeb: true }) : job) : { status: 'skipped', gaps: ['could not build its input from earlier results'] };
      }
      results.set(step.id, { capability: step.capability, ...r });
      view.status = r.status;
      mark(job, who, 'step_end', { capability: step.capability, status: r.status });
      job.evidence.push(...(r.evidence || []));
      if (r.status === 'needs_input') {
        mark(job, who, 'ask');
        job.lastQuestion = say(r.question.message);
        chief.ask(job, r.question);
        return;
      }
    }
    await synthesize(job, lang, results);
  }
}
