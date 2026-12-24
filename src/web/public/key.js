// The window's key. The start address carries it once (/?t=<key>); this tab keeps it and sends it as a
// header. Not a cookie: a browser sends 127.0.0.1's cookies to every port, so another program on this
// computer could collect it. The tab's own storage belongs to this address and port, and goes with the tab.
const NAME = 'r6-key';

export function takeKey({ location, history, storage }) {
  const given = new URLSearchParams(location.search).get('t');
  if (given && /^[0-9a-f]{64}$/.test(given)) {
    storage.setItem(NAME, given);
    history.replaceState(null, '', '/'); // out of the address bar, bookmarks and history
  }
  return storage.getItem(NAME) || '';
}
