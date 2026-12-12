# SynthIDX for DeepSeek Harness

[![CI](https://github.com/synthidx/dsh-synthidx/actions/workflows/ci.yml/badge.svg)](https://github.com/synthidx/dsh-synthidx/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

This is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin for [SynthIDX](https://synthidx.com), an AI-image detection service. Once installed, the agent can check whether an image was AI-generated, run batches, upload local files, and read detection history for signed-in accounts. The plugin connects the agent to the production SynthIDX MCP server at `https://mcp.synthidx.com/mcp`.

Ask the agent:

> Is this image AI-generated? `photo.jpg`

The agent mints an upload handle, uploads the original bytes, runs the detection, and reports a calibrated verdict with a probability band, provenance facts when present, and the SHA-256 of the bytes it analyzed.

## Requirements

- DeepSeek Harness 0.2.2-rc.5 or another release inside the declared range (see [Compatibility](#compatibility))
- Network access to `mcp.synthidx.com` and `auth.synthidx.com`
- OAuth sign-in needs a browser on the same machine as the harness

## Install

```sh
dsh plugin --profile web add dsh-synthidx
```

Restart the profile after installing. To work from a checkout instead:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-synthidx
```

## What the agent gets

The plugin bridges the MCP server's tools under the harness's standard names, adds the server's own usage instructions to the system prompt, and enables DSH's shared MCP resource tools for the server's guide document.

| Model-facing name                                                        | What it does                                                                                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `mcp__synthidx__code`                                                    | Runs SynthIDX tool calls (`codemode.detect_image(...)`, `codemode.get_quota()`, and so on) in the server's sandbox |
| `synthidx_sign_in`                                                       | Starts a browser OAuth sign-in and reconnects with the account                                                     |
| `synthidx_sign_out`                                                      | Deletes the stored token and tries to revoke it at the authorization server                                        |
| `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource` | DSH's shared tools; read the server's result-field guide                                                           |

The MCP tools reachable through `code`:

| Tool                  | Purpose                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `detect_image`        | One image: public URL, inline base64 up to 1 MiB, or an upload handle |
| `detect_batch`        | Several images with per-image results and a batch summary             |
| `get_job`             | Continue a detection that returned `status: "processing"`             |
| `get_quota`           | Identity tier, remaining allowance, reset time, and per-image price   |
| `detect_history`      | Signed-in accounts only: recent detections                            |
| `create_image_upload` | Mints an upload handle with ready-to-run `curl` commands              |

Send the original bytes. Neither the plugin nor the server needs a re-encoded copy, and re-encoding shifts the calibrated probability and strips C2PA and EXIF evidence.

## Sign-in and tiers

| Tier      | How it starts                              | Allowance                                                |
| --------- | ------------------------------------------ | -------------------------------------------------------- |
| Anonymous | Install and use; no token                  | Small daily allowance per network                        |
| Guest     | OAuth consent without signing in           | Shared guest allowance per network                       |
| Account   | `synthidx_sign_in` with a SynthIDX account | Daily account allowance, then credits; detection history |

When a tool result says authorization is required, run `synthidx_sign_in`, finish the consent page in the browser, and repeat the call. Sign-in waits for a callback on `127.0.0.1`; in a session without a browser the tool returns the authorization URL instead, and you can open it on the same machine. Upload handles stay bound to the identity that minted them, so mint a new handle after signing in.

## Data and privacy

Images you ask the agent to analyze are sent to the SynthIDX service. Processing and retention are described in the [SynthIDX privacy policy](https://synthidx.com/legal/privacy). Detection results stay in the conversation and in the server's response; the plugin stores no image copies.

OAuth state and tokens are written to `$DSH_HOME/synthidx-mcp/oauth.json` (default `~/.dsh/synthidx-mcp/oauth.json`) with mode `0600`. `synthidx_sign_out` deletes the file's token entry and calls the authorization server's revocation endpoint.

## Configuration

Override the bundle row in your profile's `cordis.patch.yml`:

```yaml
- id: synthidx-mcp
  config:
    serverUrl: https://mcp.synthidx.com/mcp
```

| Field                    | Default                             | Meaning                                                       |
| ------------------------ | ----------------------------------- | ------------------------------------------------------------- |
| `serverUrl`              | `https://mcp.synthidx.com/mcp`      | MCP endpoint of the SynthIDX server                           |
| `serverName`             | `synthidx`                          | Prefix of the bridged tool names: `mcp__<serverName>__<tool>` |
| `toolCallTimeoutMs`      | `60000`                             | Per-call timeout for bridged tools                            |
| `authorizationTimeoutMs` | `300000`                            | How long `synthidx_sign_in` waits for the browser callback    |
| `stateFile`              | `$DSH_HOME/synthidx-mcp/oauth.json` | Where OAuth state is stored                                   |

## Compatibility

`package.json` declares `engines.dsh: ">=0.2.0-rc.1 <0.3.0"`. The current release is tested against DSH 0.2.2-rc.5. DSH is in developer preview and ships breaking changes; the plugin refuses to load outside its declared range.

## Troubleshooting

- **No `mcp__synthidx__*` tools after install.** The harness could not reach the MCP endpoint. Check network and proxy settings; the plugin retries with backoff and logs each failure.
- **`synthidx_sign_in` reports that the callback server is unavailable.** Loopback binding failed. Run the harness on a machine with a browser and a free local port.
- **A tool says authorization is required.** Run `synthidx_sign_in`, then repeat the call.
- **`input_changed` after signing in.** The handle was minted under a different identity. Mint a new handle and upload the file again.

## Development

```sh
npm install
npm test
```

Two suites run without network access: the bridge test uses an in-memory MCP server, and the OAuth test runs against a local fake authorization server.

## Links

- SynthIDX: <https://synthidx.com>
- Connect guide for MCP clients: <https://synthidx.com/mcp>
- Privacy policy: <https://synthidx.com/legal/privacy>
- Terms of service: <https://synthidx.com/legal/terms>

## License

MIT. See [LICENSE](LICENSE).
