// Tests reach the window API like a script does: with the window's key in a header.
// listenWithKey starts an app's server and remembers its key by port; keyHeader(port) gives the header.
import { KEY_HEADER } from '../src/web/server.js';

const keys = new Map();

export async function listenWithKey(app, port = 0, opts) {
  const p = await app.server.listen(port, opts);
  keys.set(p, app.windowToken);
  return p;
}

export function keyHeader(port) {
  const k = keys.get(port);
  return k ? { [KEY_HEADER]: k } : {};
}
