// Plans: which capabilities run, in what order, with what input.
// The model proposes; code checks everything it can (known capability, ids, order, input shape)
// and sends the errors back once. Measured: small models often wire steps backwards or drop them,
// so a plan is never trusted unchecked.

import { check } from '../core/schema.js';

// One line per field: "name: type (required)" — the menu is drawn from the declarations (one place).
export function describeSpec(spec, indent = '    ') {
  if (!spec || spec.type !== 'object') return `${indent}${spec ? spec.type : 'any'}`;
  const lines = [];
  for (const [k, f] of Object.entries(spec.fields || {})) {
    let t = f.type;
    if (f.type === 'array') t = `array of ${f.of && f.of.type === 'object' ? 'objects' : (f.of && f.of.type) || 'any'}`;
    if (f.enum) t += ` one of ${f.enum.join('|')}`;
    if (f.of && f.of.enum) t += ` (${f.of.enum.join('|')})`;
    lines.push(`${indent}${k}: ${t}${f.required ? ' (required)' : ''}`);
  }
  return lines.join('\n') || `${indent}(no fields)`;
}

export function renderMenu(capabilities) {
  return capabilities
    .map((c) => `- ${c.name}: ${c.summary}\n  input:\n${describeSpec(c.input)}`)
    .join('\n');
}

export const PLAN_FORMAT = `Answer ONLY JSON:
{"steps":[{"id":1,"capability":"<name>","input":{...},"after":[]}]}
- One step per capability call. "after" lists the ids of steps whose results this step needs.
- A step listed in "after" must have a smaller id. A step with "after" may leave "input" as {} —
  it is filled from those results just before it runs.
- Use only capabilities from the menu and only their input fields.
- If no capability is needed (greeting, general question), answer {"steps":[]}.`;

// The conversation before this request. It tells what the request means ("that", "every day",
// an answer to an earlier question); facts still come only from step results.
export function conversationBlock(turns = []) {
  if (!turns.length) return '';
  const lines = turns.map((t) => `User: ${t.user}\nAssistant: ${t.assistant || '(no answer)'}`);
  return `Conversation so far (oldest first; the user request below is the newest message — use this to understand it, not as facts):\n${lines.join('\n\n')}`;
}

export function planPrompt({ request, menu, today, answers = [], errors = [], conversation = [], facts = '' }) {
  const convo = conversationBlock(conversation);
  const parts = [`Today (local): ${today}.`, `Capabilities:\n${menu}`, ...(facts ? [facts] : []), PLAN_FORMAT, ...(convo ? [convo] : []), `User request:\n${request}`];
  for (const a of answers) parts.push(`Earlier the system asked: ${a.question}\nThe user answered: ${a.value}`);
  if (errors.length) parts.push(`Your previous plan was rejected:\n- ${errors.join('\n- ')}\nReturn a corrected plan.`);
  return parts.join('\n\n');
}

// The JSON object, also when the model put words around it (D-966: a plan failed twice as
// "not valid JSON" and the person was told memory could not be used).
export function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(t);
  } catch (e) {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a < 0 || b <= a) throw e;
    return JSON.parse(t.slice(a, b + 1));
  }
}

// -> { steps } or { errors }
export function checkPlan(text, capabilities) {
  let raw;
  try {
    raw = parseJson(text);
  } catch {
    return { errors: ['not valid JSON'] };
  }
  if (!raw || !Array.isArray(raw.steps)) return { errors: ['missing "steps" array'] };
  const byName = new Map(capabilities.map((c) => [c.name, c]));
  const errors = [];
  const seen = new Set();
  const steps = [];
  raw.steps.forEach((s, i) => {
    const at = `step ${i + 1}`;
    if (!s || typeof s !== 'object') return errors.push(`${at} is not an object`);
    if (!Number.isInteger(s.id)) errors.push(`${at}: id must be an integer`);
    else if (seen.has(s.id)) errors.push(`${at}: id ${s.id} used twice`);
    const cap = byName.get(s.capability);
    if (!cap) errors.push(`${at}: unknown capability "${s.capability}"`);
    const after = s.after === undefined ? [] : s.after;
    if (!Array.isArray(after) || !after.every(Number.isInteger)) errors.push(`${at}: after must be a list of ids`);
    else for (const a of after) if (!seen.has(a)) errors.push(`${at}: after ${a} is not an earlier step`);
    const input = s.input === undefined ? {} : s.input;
    if (typeof input !== 'object' || input === null || Array.isArray(input)) errors.push(`${at}: input must be an object`);
    else if (cap && !(Array.isArray(after) && after.length)) {
      for (const e of check(input, cap.input, 'input')) errors.push(`${at} (${s.capability}): ${e}`);
    }
    if (Number.isInteger(s.id)) seen.add(s.id);
    steps.push({ id: s.id, capability: s.capability, input, after: Array.isArray(after) ? after : [] });
  });
  return errors.length ? { errors } : { steps };
}

// Input for a step that depends on earlier results: the model fills it, code checks it.
export function fillPrompt({ request, step, cap, results, conversation = [] }) {
  const inputs = step.after.map((id) => `Result of step ${id} (${results.get(id).capability}):\n${clip(JSON.stringify(results.get(id).output ?? null), 4000)}`);
  const convo = conversationBlock(conversation);
  return [
    ...(convo ? [convo] : []),
    `User request:\n${request}`,
    ...inputs,
    `Now call ${cap.name}: ${cap.summary}\nInput fields:\n${describeSpec(cap.input)}`,
    'Answer ONLY the JSON input object for this call, using the results above.',
  ].join('\n\n');
}

export function checkFill(text, cap) {
  let input;
  try {
    input = parseJson(text);
  } catch {
    return { errors: ['not valid JSON'] };
  }
  const errors = check(input, cap.input, 'input');
  return errors.length ? { errors } : { input };
}

export function clip(s, n) {
  return s.length > n ? `${s.slice(0, n)} …[cut ${s.length - n} chars]` : s;
}
