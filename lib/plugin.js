// Plugin wiring: options, the OAuth sign-in/sign-out tools, the MCP bridge,
// and bounded reconnect when the SynthIDX server is unreachable at startup.
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { auth } from '@modelcontextprotocol/client';

import { createBridge } from './bridge.js';
import { openInBrowser } from './browser.js';
import { startCallbackServer } from './callback-server.js';
import { createOAuthProvider } from './oauth-provider.js';
import { TokenStore } from './token-store.js';

const DEFAULT_SERVER_URL = 'https://mcp.synthidx.com/mcp';
const DEFAULT_SERVER_NAME = 'synthidx';
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const SIGN_IN_TOOL = 'synthidx_sign_in';
const SIGN_OUT_TOOL = 'synthidx_sign_out';
const MAX_RETRY_DELAY_MS = 60_000;

const SIGNED_IN_MESSAGE =
  'SynthIDX sign-in complete. This connection now uses the signed-in account. ' +
  'Call the code tool with codemode.get_quota() to confirm the current tier and quota.';
const SIGNED_OUT_MESSAGE =
  'Signed out of SynthIDX. This connection is anonymous again; account features need a new sign-in.';

/**
 * Validate and default the row config.
 * @param {Record<string, unknown>} raw
 */
export function resolveOptions(raw = {}) {
  const serverUrl = raw.serverUrl ?? DEFAULT_SERVER_URL;
  const serverName = raw.serverName ?? DEFAULT_SERVER_NAME;
  const toolCallTimeoutMs = raw.toolCallTimeoutMs ?? 60_000;
  const authorizationTimeoutMs = raw.authorizationTimeoutMs ?? 300_000;
  const stateFile = raw.stateFile ?? dshHomePath('synthidx-mcp', 'oauth.json');

  if (typeof serverUrl !== 'string' || !/^https?:\/\//.test(serverUrl)) {
    throw new Error('dsh-synthidx: serverUrl must be an http(s) URL of the SynthIDX MCP endpoint.');
  }
  if (typeof serverName !== 'string' || !SERVER_NAME_PATTERN.test(serverName)) {
    throw new Error(
      'dsh-synthidx: serverName must match [A-Za-z0-9_-]{1,32}; it becomes the mcp__<serverName>__ tool prefix.',
    );
  }
  if (typeof toolCallTimeoutMs !== 'number' || toolCallTimeoutMs <= 0) {
    throw new Error('dsh-synthidx: toolCallTimeoutMs must be a positive number of milliseconds.');
  }
  if (typeof authorizationTimeoutMs !== 'number' || authorizationTimeoutMs <= 0) {
    throw new Error(
      'dsh-synthidx: authorizationTimeoutMs must be a positive number of milliseconds.',
    );
  }
  if (typeof stateFile !== 'string' || stateFile.length === 0) {
    throw new Error('dsh-synthidx: stateFile must be a non-empty path.');
  }
  return { serverUrl, serverName, toolCallTimeoutMs, authorizationTimeoutMs, stateFile };
}

/**
 * One DSH plugin row: tools, instructions and resources from the SynthIDX MCP
 * server, plus sign-in/sign-out tools for its account-only features.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [rawConfig]
 */
export async function startPlugin(ctx, rawConfig) {
  const options = resolveOptions(rawConfig ?? {});
  const store = new TokenStore(options.stateFile, ctx.logger);

  // Own every runtime resource from the synchronous part of startup: an app
  // failure can dispose the plugin while the async connect below is waiting.
  /** @type {Array<() => void>} */
  const toolDisposers = [];
  let stopped = false;
  let retryTimer;
  let callbackServerHandle;
  ctx.effect(() => () => {
    stopped = true;
    clearTimeout(retryTimer);
    for (const dispose of toolDisposers) dispose();
    toolDisposers.length = 0;
    return Promise.allSettled([bridge.dispose(), callbackServerHandle?.close()]).then(() => {});
  });

  const callbackServer = await startCallbackServer({ logger: ctx.logger }).catch((error) => {
    ctx.logger.warn(
      `dsh-synthidx: could not start the local sign-in callback server: ${String(error)}`,
    );
    return undefined;
  });
  callbackServerHandle = callbackServer;

  const authProvider = createOAuthProvider({
    store,
    redirectUrl: callbackServer?.redirectUrl,
    clientName: 'DeepSeek Harness',
  });

  const bridge = createBridge({ ctx, options, authProvider });

  let retryDelay = 1_000;
  let signInInFlight = false;
  /** @type {{ url: string, done: Promise<void> } | undefined} */
  let pendingSignIn;

  function scheduleReconnect() {
    if (stopped) return;
    retryTimer = setTimeout(async () => {
      try {
        await bridge.connect();
        retryDelay = 1_000;
        ctx.logger.info(`dsh-synthidx: connected to ${options.serverUrl}.`);
      } catch (error) {
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY_MS);
        ctx.logger.warn(
          `dsh-synthidx: still cannot reach the SynthIDX MCP server at ${options.serverUrl}: ${String(error)}`,
        );
        scheduleReconnect();
      }
    }, retryDelay);
    retryTimer.unref?.();
  }

  async function completeSignIn(params) {
    if (params.error !== undefined) {
      throw new Error(
        `SynthIDX sign-in did not complete (${String(params.error)}). Run synthidx_sign_in again.`,
      );
    }
    if (params.code === undefined) {
      throw new Error(
        'The SynthIDX sign-in callback carried no authorization code. Run synthidx_sign_in again.',
      );
    }
    await auth(authProvider, {
      serverUrl: options.serverUrl,
      authorizationCode: params.code,
      iss: params.iss,
    });
    await bridge.connect();
  }

  async function signIn(execution) {
    if (callbackServer === undefined) {
      throw new Error(
        'SynthIDX sign-in is unavailable because the local callback server could not start on 127.0.0.1. ' +
          'Run DeepSeek Harness on a machine with a browser and a free loopback port.',
      );
    }
    if (pendingSignIn !== undefined) {
      return {
        status: 'pending',
        message:
          `A SynthIDX sign-in is already waiting for the browser. Open ${pendingSignIn.url} ` +
          'to finish it, then call synthidx_sign_in again to confirm.',
        url: pendingSignIn.url,
      };
    }
    if (signInInFlight) {
      throw new Error(
        'A SynthIDX sign-in is already running. Finish or cancel it in the browser first.',
      );
    }

    signInInFlight = true;
    try {
      store.clearTokens();
      authProvider.resetSession();
      authProvider.beginInteractive();
      const result = await auth(authProvider, { serverUrl: options.serverUrl });
      if (result === 'AUTHORIZED') {
        await bridge.connect();
        return { status: 'authorized', message: SIGNED_IN_MESSAGE };
      }
      const authorizationUrl = authProvider.takeAuthorizationUrl();
      if (authorizationUrl === undefined) {
        throw new Error(
          'The SynthIDX authorization server did not return a sign-in URL. Retry synthidx_sign_in later.',
        );
      }
      const opened = await openInBrowser(authorizationUrl.href);
      const wait = callbackServer.wait({
        state: authProvider.expectedState(),
        timeoutMs: options.authorizationTimeoutMs,
        signal: execution.signal,
      });
      const completion = wait.then(completeSignIn);
      if (!opened) {
        const url = authorizationUrl.href;
        pendingSignIn = { url, done: completion };
        completion
          .catch((error) =>
            ctx.logger.warn(`dsh-synthidx: manual sign-in failed: ${String(error)}`),
          )
          .finally(() => {
            pendingSignIn = undefined;
          });
        return {
          status: 'manual',
          message:
            `No browser could be opened automatically. Open ${url} in a browser on this machine ` +
            'to finish sign-in, then call synthidx_sign_in again to confirm.',
          url,
        };
      }
      await completion;
      return { status: 'authorized', message: SIGNED_IN_MESSAGE };
    } finally {
      authProvider.endInteractive();
      signInInFlight = false;
    }
  }

  async function signOut() {
    const tokens = store.tokens();
    const discovery = authProvider.discoveryState();
    const revocationEndpoint = discovery?.authorizationServerMetadata?.revocation_endpoint;
    const accessToken = tokens?.access_token;
    store.clearTokens();
    authProvider.resetSession();

    let revoked = false;
    if (typeof accessToken === 'string' && typeof revocationEndpoint === 'string') {
      try {
        const response = await fetch(revocationEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: accessToken, token_type_hint: 'access_token' }),
          signal: AbortSignal.timeout(5_000),
        });
        revoked = response.ok;
      } catch {
        revoked = false;
      }
    }

    await bridge.connect().catch((error) => {
      ctx.logger.warn(
        `dsh-synthidx: reconnecting anonymously after sign-out failed: ${String(error)}`,
      );
    });
    return {
      status: 'signed_out',
      revoked,
      message: revoked
        ? SIGNED_OUT_MESSAGE
        : `${SIGNED_OUT_MESSAGE} The local token was deleted; revoking it at the authorization server did not confirm.`,
    };
  }

  function authTool(name, description, execute) {
    toolDisposers.push(
      ctx.tools.register({
        name,
        description,
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
          schema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              message: { type: 'string' },
              url: { type: 'string' },
              revoked: { type: 'boolean' },
            },
            required: ['status'],
            additionalProperties: true,
          },
          render: (_args, value) => [
            { type: 'text', text: String(value.message ?? `SynthIDX: ${value.status}`) },
          ],
        },
        execute,
      }),
    );
  }

  authTool(
    SIGN_IN_TOOL,
    'Sign in to SynthIDX through the browser to unlock account-only features such as detection ' +
      'history and account quota. The browser returns to a local callback page; this tool then ' +
      'reconnects with the signed-in account. Run it when a SynthIDX tool result reports that ' +
      'authorization is required.',
    signIn,
  );
  authTool(
    SIGN_OUT_TOOL,
    'Sign this DeepSeek Harness session out of SynthIDX and return the MCP connection to ' +
      'anonymous use. Deletes the locally stored token after trying to revoke it at the ' +
      'authorization server.',
    signOut,
  );

  try {
    await bridge.connect();
    ctx.logger.info(`dsh-synthidx: connected to ${options.serverUrl}.`);
  } catch (error) {
    ctx.logger.warn(
      `dsh-synthidx: initial connection to ${options.serverUrl} failed; tools are unavailable until retry: ${String(error)}`,
    );
    scheduleReconnect();
  }

  // Plugin startup resolves to startup work only: a truthy return value is
  // treated as a disposer by Cordis and fails the plugin. Runtime handles stay
  // in module scope.
}
