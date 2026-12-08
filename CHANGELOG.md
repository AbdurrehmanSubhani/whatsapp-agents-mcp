# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [2.0.0] - 2026-12-08

### Upgrading from 1.x

- Agents registered by 1.x `setup` run the unpinned `npx -y whatsapp-agents-mcp`, so they start 2.0.0 on
  their next launch. Re-run `npx -y whatsapp-agents-mcp setup` to pin them to `@2`.
- HTTP clients now need `Authorization: Bearer <token>`: use the token in `<state dir>/http-token`, or set
  `MCP_HTTP_BEARER_TOKEN`.
- If an agent sends files from hidden folders or the state folder, move them elsewhere first.

### Security

- **Breaking:** the HTTP transport now requires a bearer token on loopback too. With no
  `MCP_HTTP_BEARER_TOKEN`, it generates one into `<state dir>/http-token` (mode 600) and reuses it.
  `MCP_HTTP_NO_AUTH=1` restores the old behaviour, on loopback only.
- **Breaking:** `whatsapp_send_media` refuses hidden files and folders (`.env`, `.ssh/`, `.git/`) and the
  server's state folder, even inside `WHATSAPP_FILE_ROOTS`. When a client starts the server in your home
  folder, file access defaults to `<state dir>/files`, as it already did for `/`.
- **Breaking:** `WHATSAPP_PERMISSION_RELAY` is refused together with `WHATSAPP_ALLOWED_SENDERS=*`.
- The API key is never sent over plain http: `WHATSAPP_API_BASE_URL` must be https (except on
  localhost), and media downloads require the API's exact origin or https to a platform media host.
- `setup` registers `npx -y whatsapp-agents-mcp@<major>` instead of an unpinned spec.
- Releases publish with npm trusted publishing (OIDC) instead of a stored npm token. GitHub Actions are
  pinned by commit SHA.
- The credentials file is written via a fresh temporary file (`wx`), never through an existing file or
  symlink.

### Fixed

- Running `pair` while a server is running no longer loses the pairing: the server's next poll
  overwrote it. The running server now also picks up new pairings without a restart.
- `loadConfig(..., { keychain: null })` and `resolveToken(..., undefined)` really skip the OS keychain;
  before, they read it anyway, so the test suite read a developer's saved key and failed on machines
  that had one.

### Changed

- README: new "Receiving messages: pull or push" section. It explains that the platform only long-polls,
  compares pull and push, and lists what push needs: Claude Code in an interactive terminal, the
  development-channels flag, a claude.ai or Console login, `channelsEnabled` on Team and Enterprise, and
  one push session per agent. The Claude desktop app can't receive pushes.
- Without `--channel`, the server's instructions now tell the agent that replies are not pushed, to keep
  calling `whatsapp_get_updates` while it waits for an answer, and where push mode is documented.
- Setup's closing note links to the new section.

## [1.1.0] - 2026-12-08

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

[2.0.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v2.0.0
[1.1.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v1.1.0
[0.1.0]: https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/releases/tag/v0.1.0
