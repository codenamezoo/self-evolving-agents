// Opens a local address in the person's default browser (used once, at the first start).
import { spawn } from 'node:child_process';

export function openCommand(url, platform = process.platform) {
  if (!/^http:\/\/127\.0\.0\.1:\d+(\/|\/\?t=[0-9a-f]{64})?$/.test(url)) throw new Error(`refusing to open ${url}`);
  if (platform === 'win32') return ['cmd.exe', ['/c', 'start', '""', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

export function openBrowser(url, run = spawn) {
  const [cmd, args] = openCommand(url);
  try {
    const child = run(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {}); // no browser opener: the address is printed anyway
    child.unref();
  } catch {
    // same: printing the address is enough
  }
}
