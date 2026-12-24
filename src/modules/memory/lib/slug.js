/** Topic -> slug: lower-case letters, digits, hangul, dashes. */
export function slugify(topic) {
  const raw = String(topic).trim().toLowerCase();
  const slug = raw
    .replace(/[^a-z0-9\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'topic';
}
