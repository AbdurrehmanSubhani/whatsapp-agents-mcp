# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-07

### Added

- `setup` command, and the default when run in a terminal: paste and verify your API key, pair your phone,
  then pick agents to register the server in. Supports 25 clients through [add-mcp](https://github.com/neon-solutions/add-mcp);
  Claude Code and Codex use their own `mcp add` commands when installed. Scriptable with
  `--client <id>`, `--yes`, `--skip-pair` and `--insecure-storage`.
- The API key is stored in the OS keychain (macOS Keychain, Windows Credential Manager, Linux Secret
  Service) via [@napi-rs/keyring](https://github.com/Brooooooklyn/keyring-node). Where no keychain
  exists, it falls back to `~/.whatsapp-agents-mcp/credentials.json` (mode 600), so agent configs carry
  no secrets. Lookup order: `WHATSAPP_API_TOKEN`, then `WHATSAPP_API_TOKEN_FILE`, then the keychain, then
  the file. `WHATSAPP_DISABLE_KEYCHAIN=1` turns the keychain off.
- `logout` command to remove the saved key.

### Changed

- When an MCP client starts the server with `/` as its working directory, file access now defaults to
  `<state dir>/files` instead of the whole disk.
- Running `stdio` by hand in a terminal prints a short note on stderr explaining that an MCP client starts
  it. Nothing changes when a client launches it.
- README: leads with one-command setup; the MCP Inspector command now passes the API key with `-e`;
  emoji removed.
- `npm run inspect` passes `WHATSAPP_API_TOKEN` through to the server.

## [0.1.0] - 2026-12-07

### Added

- MCP server for the WhatsApp Agent Platform API v1 with six tools: `whatsapp_get_updates`,
  `whatsapp_send_text`, `whatsapp_send_media`, `whatsapp_mark_read`, `whatsapp_download_media`
  and `whatsapp_delete_media`.
- stdio and Streamable HTTP transports, each serving clients on both the `2026-07-28` and the 2025
  (`initialize`) protocol.
- Live push mode (`--channel`) for MCP clients that support channels, with optional tool-permission
  relay to WhatsApp.
- `pair` command to approve the WhatsApp account allowed to reach the model.
- Platform-conformant polling (single poller, persisted offsets, de-duplication), client-side rate
  limits, and a retry policy that never double-sends.
- HTTP hardening: loopback by default, Host/Origin validation, optional bearer auth.

[0.2.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v0.2.0
[0.1.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v0.1.0
