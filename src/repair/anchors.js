// ANCHOR. The few files that self-repair may never change: if any of them changed, no later check
// could be trusted (approval, the gate, applying, reverting, the supervisor and their own tests).
// A change to an anchor is made by a person, outside the system's own path.
//
// One list, one place. Paths are relative to the install root, with forward slashes;
// an entry ending in "/" covers everything under it.

export const ANCHORS = [
  'src/repair/anchors.js',
  'src/repair/gate.js',
  'src/repair/apply.js',
  'src/repair/routes.js',
  'src/main.js',
  'test/repair_anchor.test.js',
  'test/gate_text.test.js',
  'test/startup.test.js',
  'test/privacy_gate.test.js',
  'test/window_lock.test.js',
  'test/net.test.js',
  'tools/privacy_gate.js',
  '.githooks/',
  '.gitattributes', // could hide a file's changes from the patch a person reads
  '.gitignore',
  'package.json',
];

export function normalize(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

// -> the changed paths that are anchors (empty = none)
export function anchorsTouched(paths, anchors = ANCHORS) {
  const out = [];
  for (const raw of paths) {
    const p = normalize(raw);
    const lower = p.toLowerCase(); // Windows file systems ignore case; so does this check
    if (anchors.some((a) => (a.endsWith('/') ? lower.startsWith(a.toLowerCase()) : lower === a.toLowerCase()))) out.push(p);
  }
  return out;
}
