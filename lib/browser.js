// Open one URL in the user's default browser without waiting for it to exit.
import { spawn } from 'node:child_process';

/**
 * @param {string} url
 * @returns {Promise<boolean>} whether a browser launcher started successfully
 */
export function openInBrowser(url) {
  const { platform } = process;
  const [command, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn(command, args, { stdio: 'ignore', detached: true });
    } catch {
      finish(false);
      return;
    }
    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));
    child.unref();
  });
}
