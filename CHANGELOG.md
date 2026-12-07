# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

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

[0.1.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v0.1.0
