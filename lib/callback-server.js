// Loopback OAuth callback for the browser sign-in. One listener per plugin
// instance on an ephemeral 127.0.0.1 port; the redirect URI stays stable for
// the lifetime of the session so a dynamic client registration can be reused.
import { createServer } from 'node:http';

const SUCCESS_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>SynthIDX sign-in</title></head>
<body style="font-family: system-ui, sans-serif; margin: 3rem; line-height: 1.5;">
<h1>SynthIDX sign-in complete</h1>
<p>Close this tab and return to DeepSeek Harness.</p>
</body>
</html>
`;

const FAILURE_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>SynthIDX sign-in</title></head>
<body style="font-family: system-ui, sans-serif; margin: 3rem; line-height: 1.5;">
<h1>SynthIDX sign-in did not finish</h1>
<p>Return to DeepSeek Harness and run the SynthIDX sign-in tool again.</p>
</body>
</html>
`;

/**
 * @param {{ path?: string, logger?: { warn(message: string): void } }} [options]
 */
export async function startCallbackServer({ path = '/callback', logger } = {}) {
  /** @type {{ state: string | undefined, resolve: (params: object) => void, reject: (error: Error) => void } | undefined} */
  let attempt;

  const respond = (response, status, body) => {
    response.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    response.end(body);
  };

  const server = createServer((request, response) => {
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1');
    } catch {
      respond(response, 400, FAILURE_PAGE);
      return;
    }
    if (request.method !== 'GET' || url.pathname !== path) {
      respond(response, 404, '<!doctype html><title>Not found</title>');
      return;
    }
    const params = {
      code: url.searchParams.get('code') ?? undefined,
      state: url.searchParams.get('state') ?? undefined,
      iss: url.searchParams.get('iss') ?? undefined,
      error: url.searchParams.get('error') ?? undefined,
    };
    if (attempt === undefined) {
      respond(response, 409, FAILURE_PAGE);
      return;
    }
    if (attempt.state !== undefined && params.state !== attempt.state) {
      // A callback for a different attempt: answer without touching this one.
      respond(response, 400, FAILURE_PAGE);
      return;
    }
    const current = attempt;
    respond(response, 200, params.error === undefined ? SUCCESS_PAGE : FAILURE_PAGE);
    current.resolve(params);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The SynthIDX callback server did not report a loopback port.');
  }

  return {
    redirectUrl: `http://127.0.0.1:${address.port}${path}`,

    /**
     * Resolve with the callback query once the browser returns.
     * @param {{ state?: string, timeoutMs: number, signal?: AbortSignal }} options
     */
    wait({ state, timeoutMs, signal }) {
      if (attempt !== undefined) {
        throw new Error('Another SynthIDX sign-in callback is already pending.');
      }
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          attempt = undefined;
        };
        const fail = (error) => {
          const current = attempt;
          cleanup();
          current?.reject(error);
        };
        const timer = setTimeout(() => {
          fail(
            new Error(
              'Timed out waiting for the SynthIDX sign-in to finish in the browser. ' +
                'Run the synthidx_sign_in tool again to retry.',
            ),
          );
        }, timeoutMs);
        timer.unref?.();
        const onAbort = () => fail(new Error('SynthIDX sign-in was cancelled.'));
        if (signal?.aborted) {
          reject(new Error('SynthIDX sign-in was cancelled.'));
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        attempt = {
          state,
          resolve: (params) => {
            cleanup();
            resolve(params);
          },
          reject,
        };
      });
    },

    async close() {
      attempt?.reject(new Error('The SynthIDX plugin is shutting down.'));
      attempt = undefined;
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
