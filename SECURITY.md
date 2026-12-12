# Security

Report vulnerabilities privately through this repository's **Security** tab:
choose **Report a vulnerability** (GitHub Security Advisories). Do not open a
public issue for an undisclosed vulnerability.

This plugin stores OAuth tokens on disk under `$DSH_HOME/synthidx-mcp/` with
mode `0600`. If you believe a token was exposed, run `synthidx_sign_out` in the
agent and sign in again.
