import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { auth } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';

import { startCallbackServer } from '../lib/callback-server.js';
import { createOAuthProvider } from '../lib/oauth-provider.js';
import { TokenStore } from '../lib/token-store.js';

const logger = { warn() {}, info() {} };

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port)),
  );
}

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function startResourceServer(asUrl) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          resource: `http://127.0.0.1:${server.address().port}/mcp`,
          authorization_servers: [asUrl],
          scopes_supported: ['mcp:read'],
        }),
      );
      return;
    }
    response.writeHead(404).end();
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}/mcp` };
}

async function startAuthorizationServer() {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const issuer = `http://127.0.0.1:${server.address().port}`;
    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          registration_endpoint: `${issuer}/register`,
          revocation_endpoint: `${issuer}/revoke`,
          scopes_supported: ['mcp:read'],
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
          authorization_response_iss_parameter_supported: true,
        }),
      );
      return;
    }
    if (request.method === 'POST' && url.pathname === '/register') {
      const body = JSON.parse(await readBody(request));
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          client_id: 'test-client',
          client_id_issued_at: Math.floor(Date.now() / 1000),
          redirect_uris: body.redirect_uris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/authorize') {
      const redirect = new URL(url.searchParams.get('redirect_uri'));
      redirect.searchParams.set('code', 'test-code');
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      redirect.searchParams.set('iss', issuer);
      response.writeHead(302, { location: redirect.href }).end();
      return;
    }
    if (request.method === 'POST' && url.pathname === '/token') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          access_token: 'access-1',
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'refresh-1',
          scope: 'mcp:read',
        }),
      );
      return;
    }
    if (request.method === 'POST' && url.pathname === '/revoke') {
      response.writeHead(200).end();
      return;
    }
    response.writeHead(404).end();
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('OAuth sign-in', () => {
  it('registers, redirects, exchanges the code and persists the tokens', async () => {
    const as = await startAuthorizationServer();
    const resource = await startResourceServer(as.url);
    const callback = await startCallbackServer();
    const dir = mkdtempSync(join(tmpdir(), 'dsh-synthidx-oauth-'));
    const store = new TokenStore(join(dir, 'oauth.json'), logger);
    const provider = createOAuthProvider({
      store,
      redirectUrl: callback.redirectUrl,
      clientName: 'DeepSeek Harness',
    });

    try {
      provider.beginInteractive();
      const first = await auth(provider, { serverUrl: resource.url });
      expect(first).toBe('REDIRECT');
      const authorizationUrl = provider.takeAuthorizationUrl();
      expect(authorizationUrl).toBeInstanceOf(URL);

      const waiting = callback.wait({
        state: provider.expectedState(),
        timeoutMs: 5000,
        signal: new AbortController().signal,
      });
      const response = await fetch(authorizationUrl, { redirect: 'follow' });
      expect(response.status).toBe(200);
      const params = await waiting;
      expect(params.code).toBe('test-code');

      await auth(provider, {
        serverUrl: resource.url,
        authorizationCode: params.code,
        iss: params.iss,
      });
      expect(store.tokens()?.access_token).toBe('access-1');
      expect(store.tokens()?.refresh_token).toBe('refresh-1');
      expect(store.clientInformationFor(as.url)?.client_id).toBe('test-client');

      const reloaded = new TokenStore(join(dir, 'oauth.json'), logger);
      expect(reloaded.tokens()?.access_token).toBe('access-1');
    } finally {
      provider.endInteractive();
      await callback.close();
      resource.server.close();
      as.server.close();
    }
  });
});
