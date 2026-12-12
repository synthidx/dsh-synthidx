# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-12

### Added

- DeepSeek Harness bundle (`dsh.bundle.patch`) that connects the agent to the
  SynthIDX MCP server at `https://mcp.synthidx.com/mcp`.
- Bridged MCP tools under official names (`mcp__synthidx__*`), the server
  instructions as a system-prompt section, and the server resources through the
  harness's shared MCP resource tools.
- `synthidx_sign_in` and `synthidx_sign_out` tools implementing OAuth sign-in
  (dynamic client registration, PKCE, loopback callback) for account-only
  features. Anonymous use works without a token.
