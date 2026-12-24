const SECTION_SOFT_MAX = 4000;

/**
 * Split document text into sections.
 * Markdown headings (#..######) start sections; without headings, pack blank-line
 * paragraphs into sections of at most ~4000 characters.
 */
export function splitCard(text) {
  const body = String(text).replace(/^\s+|\s+$/g, '');
  if (/^#{1,6}[ \t]+\S/m.test(body)) return splitByHeadings(body);
  return splitByParagraphs(body);
}

function splitByHeadings(body) {
  const lines = body.split('\n');
  const sections = [];
  let current = null;
  for (const line of lines) {
    const m = /^(#{1,6})[ \t]+(.*)$/.exec(line);
    if (m) {
      if (current) sections.push(finish(current));
      current = { heading: m[2].replace(/\s+$/g, ''), lines: [] };
    } else {
      if (!current) current = { heading: '', lines: [] };
      current.lines.push(line);
    }
  }
  if (current) sections.push(finish(current));
  return sections.length ? sections : [{ heading: '', text: body }];
}

function finish(section) {
  return {
    heading: section.heading,
    text: section.lines.join('\n').replace(/^\s+|\s+$/g, ''),
  };
}

function splitByParagraphs(body) {
  const paras = body.split(/\n[ \t]*\n/);
  const sections = [];
  let buf = '';
  const push = () => {
    if (buf) sections.push({ heading: '', text: buf });
    buf = '';
  };
  for (const p of paras) {
    if (!p) continue;
    if (!buf) {
      if (p.length > SECTION_SOFT_MAX) {
        hardSplit(p, sections);
      } else {
        buf = p;
      }
      continue;
    }
    if (buf.length + 2 + p.length <= SECTION_SOFT_MAX) {
      buf = `${buf}\n\n${p}`;
    } else {
      push();
      if (p.length > SECTION_SOFT_MAX) hardSplit(p, sections);
      else buf = p;
    }
  }
  push();
  return sections.length ? sections : [{ heading: '', text: body }];
}

function hardSplit(text, sections) {
  for (let i = 0; i < text.length; i += SECTION_SOFT_MAX) {
    sections.push({ heading: '', text: text.slice(i, i + SECTION_SOFT_MAX) });
  }
}

/** Rebuild a single text field from card sections for read/recall. */
export function cardText(sections) {
  return sections
    .map((s) => {
      if (s.heading) return `# ${s.heading}\n${s.text}`.replace(/\s+$/g, '');
      return s.text;
    })
    .join('\n\n');
}
