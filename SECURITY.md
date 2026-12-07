# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/security/advisories/new).
Do not open a public issue.

Include the affected version, the transport (stdio, `--channel` or HTTP) and steps to reproduce. Never
include real API keys or WhatsApp identifiers. You should get a response within a week.

## Supported versions

Only the latest minor release receives security fixes.

## Scope

Issues in this server are in scope, for example:

- bypassing sender gating
- reading files outside `WHATSAPP_FILE_ROOTS`
- leaking the API key
- bypassing HTTP Host/Origin validation or bearer authentication

Issues in the WhatsApp Agent Platform itself, or in MCP clients, should go to their vendors.
