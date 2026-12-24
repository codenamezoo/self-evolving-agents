// Small structural checker for envelopes, declarations and settings.
// Unknown fields and missing required fields are errors — contracts between modules stay exact.
//
// Spec forms:
//   { type: 'string' | 'number' | 'integer' | 'boolean' | 'any', min?, max?, enum? }
//   { type: 'array', of: spec, min?, max? }
//   { type: 'object', fields: { name: spec & { required?: true } }, extra?: true }
//   { type: 'map', of: spec }                      object with free keys, typed values

export class SchemaError extends Error {
  constructor(what, errors) {
    super(`${what}: ${errors.join('; ')}`);
    this.name = 'SchemaError';
    this.errors = errors;
  }
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

export function check(value, spec, at = '$', errors = []) {
  const t = spec.type;
  if (t === 'any') return errors;
  if (t === 'integer') {
    if (!Number.isInteger(value)) errors.push(`${at} must be an integer`);
  } else if (t === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) errors.push(`${at} must be a number`);
  } else if (t === 'map') {
    if (typeOf(value) !== 'object') errors.push(`${at} must be an object`);
    else for (const [k, v] of Object.entries(value)) check(v, spec.of, `${at}.${k}`, errors);
    return errors;
  } else if (typeOf(value) !== t) {
    errors.push(`${at} must be ${t === 'object' || t === 'array' ? 'an' : 'a'} ${t}`);
    return errors;
  }
  if (spec.enum && !spec.enum.includes(value)) errors.push(`${at} must be one of ${spec.enum.join(', ')}`);
  if (t === 'string' || t === 'array') {
    if (spec.min !== undefined && value.length < spec.min) errors.push(`${at} is shorter than ${spec.min}`);
    if (spec.max !== undefined && value.length > spec.max) errors.push(`${at} is longer than ${spec.max}`);
  }
  if ((t === 'number' || t === 'integer') && typeof value === 'number') {
    if (spec.min !== undefined && value < spec.min) errors.push(`${at} is below ${spec.min}`);
    if (spec.max !== undefined && value > spec.max) errors.push(`${at} is above ${spec.max}`);
  }
  if (t === 'array') value.forEach((v, i) => check(v, spec.of, `${at}[${i}]`, errors));
  if (t === 'object') {
    const fields = spec.fields || {};
    for (const [k, f] of Object.entries(fields)) {
      if (value[k] === undefined) {
        if (f.required) errors.push(`${at}.${k} is missing`);
      } else check(value[k], f, `${at}.${k}`, errors);
    }
    if (!spec.extra) for (const k of Object.keys(value)) if (!Object.hasOwn(fields, k)) errors.push(`${at}.${k} is not a known field`);
  }
  return errors;
}

export function assertValid(value, spec, what = 'value') {
  const errors = check(value, spec);
  if (errors.length) throw new SchemaError(what, errors);
  return value;
}
