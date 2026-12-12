// dsh-synthidx — a DeepSeek Harness bundle that exposes the SynthIDX MCP
// server (AI-image detection and provenance tools) to the agent, including
// OAuth sign-in for account-only features.
//
// `apply` must stay an async function: Cordis only awaits startup work from
// prototype-less plugin functions, and the initial MCP tool sync has to
// finish before the first turn sees the bridged tools.
import { startPlugin } from './lib/plugin.js';

export const name = 'synthidx-mcp';
export const inject = ['tools'];

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export async function apply(ctx, config) {
  return startPlugin(ctx, config);
}
