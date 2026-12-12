// One MCP connection generation to the SynthIDX server plus everything it
// publishes to the harness: bridged tools under the official
// `mcp__<serverName>__<raw>` names, the server instructions as a prompt
// section, and the server's resources through the shared MCP resource tools.
import { createHash } from 'node:crypto';

import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client';
import {
  Client,
  InsufficientScopeError,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';

import { AUTH_REQUIRED } from './oauth-provider.js';
import { PLUGIN_VERSION } from './version.js';

const MAX_PUBLIC_NAME_LENGTH = 64;
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g;
const HASH_LENGTH = 12;

const AUTH_GUIDE =
  'SynthIDX account features need sign-in: when a tool result says authorization is ' +
  'required, run the synthidx_sign_in tool, then retry the call.';

/**
 * The official server-qualified tool name, copied from @deepseek-ai/dsh-mcp-client
 * so this bridge keeps the same session-history and permission-rule identity.
 * @param {string} serverName
 * @param {string} rawName
 */
function publicToolName(serverName, rawName) {
  const joined = `mcp__${serverName}__${rawName}`;
  const normalized = joined.replace(INVALID_NAME_CHARS, '_');
  if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH) return normalized;
  const hash = createHash('sha256')
    .update(`${serverName}\0${rawName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH);
  return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}

/**
 * @param {{
 *   ctx: import('@deepseek-ai/cordis').Context,
 *   options: { serverUrl: string, serverName: string, toolCallTimeoutMs: number },
 *   authProvider: object,
 *   createTransport?: () => import('@modelcontextprotocol/client').Transport,
 * }} deps
 */
export function createBridge({ ctx, options, authProvider, createTransport }) {
  /** @type {InstanceType<typeof Client> | undefined} */
  let client;
  /** @type {import('@modelcontextprotocol/client').Transport | undefined} */
  let transport;
  let instructions = '';
  /** @type {Map<string, () => void>} */
  let toolDisposers = new Map();
  let promptDisposer;
  let resourcesDisposer;
  let resourcesRegistered = false;

  function transportFor() {
    if (createTransport !== undefined) return createTransport();
    return new StreamableHTTPClientTransport(new URL(options.serverUrl), {
      authProvider,
    });
  }

  /** Connect one generation and publish its tools, instructions and resources. */
  async function connect() {
    const nextTransport = transportFor();
    const nextClient = new Client({ name: 'dsh-synthidx', version: PLUGIN_VERSION });
    try {
      await nextClient.connect(nextTransport);
    } catch (error) {
      await nextTransport.close().catch(() => {});
      throw error;
    }
    const previousTransport = transport;
    client = nextClient;
    transport = nextTransport;
    instructions = nextClient.getInstructions() ?? '';
    await syncTools();
    registerPromptSection();
    registerResources();
    if (previousTransport !== undefined) {
      await previousTransport.close().catch(() => {});
    }
  }

  async function syncTools() {
    if (client === undefined) throw new Error('The SynthIDX MCP connection is not open.');
    const capabilities = client.getServerCapabilities();
    const response =
      capabilities?.tools === undefined
        ? { tools: [] }
        : await client.listTools(undefined, { cacheMode: 'refresh' });

    const previous = toolDisposers;
    toolDisposers = new Map();
    for (const dispose of previous.values()) dispose();

    for (const tool of response.tools) {
      const publicName = publicToolName(options.serverName, tool.name);
      toolDisposers.set(
        publicName,
        ctx.tools.register(
          createMcpToolDefinition(ctx, {
            name: publicName,
            rawName: tool.name,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
            taskRequired: tool.execution?.taskSupport === 'required',
            call: (args, execution) => callTool(tool, args, execution),
          }),
        ),
      );
    }
  }

  async function callTool(tool, args, execution) {
    if (client === undefined) throw new Error('The SynthIDX MCP connection is not open.');
    try {
      return await client.callTool(
        { name: tool.name, arguments: args },
        {
          signal: execution.signal,
          timeout: options.toolCallTimeoutMs,
          toolDefinition: tool,
        },
      );
    } catch (error) {
      if (error instanceof UnauthorizedError || error instanceof InsufficientScopeError) {
        throw new Error(AUTH_REQUIRED);
      }
      throw error;
    }
  }

  function promptText() {
    if (instructions === '') return '';
    return `### MCP server: ${options.serverName}\n\n${instructions}\n\n${AUTH_GUIDE}`;
  }

  function registerPromptSection() {
    if (promptDisposer !== undefined) return;
    ctx.inject(['systemPrompt'], (inner) => {
      promptDisposer = inner.systemPrompt.section({
        name: `mcp:${options.serverName}`,
        order: inner.systemPrompt.getSectionOrder('MCP_SERVERS'),
        interpolate: false,
        text: () => promptText(),
      });
    });
  }

  function registerResources() {
    if (resourcesRegistered || client === undefined) return;
    if (client.getServerCapabilities()?.resources === undefined) return;
    resourcesRegistered = true;
    ctx.inject(['mcpResources'], (inner) => {
      resourcesDisposer = inner.mcpResources.register(options.serverName, {
        async request(request, execution) {
          if (client === undefined) throw new Error('The SynthIDX MCP connection is not open.');
          const signal = execution.signal;
          switch (request.method) {
            case 'resources/list':
              return client.listResources(
                request.cursor === undefined ? undefined : { cursor: request.cursor },
                { signal },
              );
            case 'resources/templates/list':
              return client.listResourceTemplates(
                request.cursor === undefined ? undefined : { cursor: request.cursor },
                { signal },
              );
            case 'resources/read':
              return client.readResource({ uri: request.uri }, { signal });
            default:
              throw new Error(`Unsupported MCP resource method: ${String(request.method)}`);
          }
        },
      });
    });
  }

  async function dispose() {
    for (const disposeTool of toolDisposers.values()) disposeTool();
    toolDisposers.clear();
    if (typeof promptDisposer === 'function') promptDisposer();
    if (typeof resourcesDisposer === 'function') resourcesDisposer();
    const activeTransport = transport;
    transport = undefined;
    client = undefined;
    if (activeTransport !== undefined) await activeTransport.close().catch(() => {});
  }

  return { connect, dispose, publicName: (raw) => publicToolName(options.serverName, raw) };
}
