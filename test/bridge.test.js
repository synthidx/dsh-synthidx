import { InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createBridge } from '../lib/bridge.js';

function fakeContext() {
  const registrations = new Map();
  return {
    registrations,
    tools: {
      register(definition) {
        if (registrations.has(definition.name)) {
          throw new Error(`duplicate tool ${definition.name}`);
        }
        registrations.set(definition.name, definition);
        return () => registrations.delete(definition.name);
      },
    },
    inject() {},
    get() {
      return undefined;
    },
    logger: { info() {}, warn() {} },
  };
}

async function testServer() {
  const server = new McpServer(
    { name: 'synthidx-test', version: '0.0.1' },
    { instructions: 'Use the code tool.' },
  );
  server.registerTool(
    'code',
    {
      description: 'Run JS against the test tool table.',
      inputSchema: z.object({ code: z.string() }),
    },
    async ({ code }) => ({ content: [{ type: 'text', text: `ran:${code}` }] }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  return { server, clientTransport };
}

describe('createBridge', () => {
  it('registers the MCP tools under the official server-qualified names and calls them', async () => {
    const ctx = fakeContext();
    const { server, clientTransport } = await testServer();
    const bridge = createBridge({
      ctx,
      options: {
        serverUrl: 'http://127.0.0.1:1/mcp',
        serverName: 'synthidx',
        toolCallTimeoutMs: 5000,
      },
      authProvider: {},
      createTransport: () => clientTransport,
    });

    await bridge.connect();
    const definition = ctx.registrations.get('mcp__synthidx__code');
    expect(definition).toBeDefined();

    const value = await definition.execute(
      { code: '1+1' },
      { signal: new AbortController().signal },
    );
    expect(value.content).toEqual([{ type: 'text', text: 'ran:1+1' }]);
    const rendered = definition.output.render({ code: '1+1' }, value);
    expect(rendered).toEqual([{ type: 'text', text: 'ran:1+1' }]);

    await bridge.dispose();
    expect(ctx.registrations.size).toBe(0);
    await server.close();
  });
});
