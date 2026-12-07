# WhatsApp MCP Server: chat with Claude from WhatsApp

[![npm version](https://img.shields.io/npm/v/whatsapp-agents-mcp.svg)](https://www.npmjs.com/package/whatsapp-agents-mcp)
[![CI](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/node/v/whatsapp-agents-mcp.svg)](https://nodejs.org)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.AbdurrehmanSubhani%2Fwhatsapp--agents--mcp-6E56CF)](https://registry.modelcontextprotocol.io/v0.1/servers?search=whatsapp-agents-mcp)

**whatsapp-agents-mcp** is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for the
**WhatsApp Agent Platform**. It lets Claude Code, Claude Desktop, Cursor, VS Code and any other MCP client
read and send WhatsApp messages, photos, voice notes and documents through your own WhatsApp agent.

In **channel mode**, messages you send from your phone arrive live in a running Claude Code session. Claude
replies on WhatsApp, and can even ask you there before it runs a command.

```bash
npx -y whatsapp-agents-mcp --help
```

> Unofficial community project. Not affiliated with, endorsed by or sponsored by WhatsApp or Meta.
> "WhatsApp" is a trademark of its owner.

## Features

- **Two-way WhatsApp messaging for AI agents:** text, images, audio and voice notes, video, documents,
  stickers, reactions, quoted replies, read receipts and typing indicators.
- **Every MCP transport:** stdio and Streamable HTTP. Each serves clients on the current
  `2026-07-28` MCP spec and on the older `initialize`-based protocol.
- **Claude Code channel:** inbound WhatsApp messages are pushed straight into your session (`--channel`).
- **Permission relay:** approve or deny Claude's tool use from WhatsApp (`yes abcde` / `no abcde`).
- **Safe by default:** only approved senders reach the model, file access is limited to the folders you
  choose, and the HTTP transport binds to localhost with DNS-rebinding protection and optional bearer auth.
- **Follows the platform manual:** one poller per agent, persisted offsets, client-side rate limits, and
  retries that never send a message twice.
- **Production-grade:** TypeScript, the official MCP SDK v2, typed tool inputs and outputs, and 45 tests
  covering an in-memory fake of the WhatsApp API, HTTP, and the real binary over stdio.

## Quick start

You need **Node.js 22+** and a WhatsApp agent.

1. **Create an agent and copy its API key.** In WhatsApp, open **Settings → Agents → Create an agent**,
   then the agent's **Chat info → API key**.
2. **Approve your WhatsApp account.** Only approved senders can reach the model:
   ```bash
   WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp pair
   ```
   Send the six-digit code it prints to your agent from WhatsApp. This saves your account to
   `~/.whatsapp-agents-mcp/`.
3. **Add it to your MCP client** using one of the sections below.

## Setup by client

### Claude Code: WhatsApp tools

```bash
claude mcp add -s user whatsapp -e WHATSAPP_API_TOKEN=your-key -- npx -y whatsapp-agents-mcp
```

Ask Claude *"check my WhatsApp"* or *"send me the summary on WhatsApp"*.

### Claude Code: always-connected channel

A channel pushes each WhatsApp message into one open Claude Code session as it arrives. Run it in a
dedicated folder so that only that session polls WhatsApp. A local-scope server overrides the user-scope
one in that folder:

```bash
mkdir -p ~/whatsapp-channel && cd ~/whatsapp-channel
claude mcp add -s local whatsapp -e WHATSAPP_API_TOKEN=your-key -- npx -y whatsapp-agents-mcp --channel
claude --dangerously-load-development-channels server:whatsapp
```

Keep that terminal open (or run it inside `tmux`) and message your agent from your phone. To approve
tool use from WhatsApp, add `-e WHATSAPP_PERMISSION_RELAY=1`.

Things to know:

- Channels are a [Claude Code research preview](https://code.claude.com/docs/en/channels), and custom
  channels need the development flag shown above.
- Messages only arrive while that session is open.
- On Team and Enterprise plans, an admin must enable channels.
- Run only **one** channel session per agent. See [Troubleshooting](#troubleshooting).

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "npx",
      "args": ["-y", "whatsapp-agents-mcp"],
      "env": { "WHATSAPP_API_TOKEN": "your-key" }
    }
  }
}
```

### Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "npx",
      "args": ["-y", "whatsapp-agents-mcp"],
      "env": { "WHATSAPP_API_TOKEN": "your-key" }
    }
  }
}
```

### VS Code (GitHub Copilot agent mode)

Add this to `.vscode/mcp.json`:

```json
{
  "inputs": [{ "type": "promptString", "id": "wa-token", "description": "WhatsApp agent API key", "password": true }],
  "servers": {
    "whatsapp": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "whatsapp-agents-mcp"],
      "env": { "WHATSAPP_API_TOKEN": "${input:wa-token}" }
    }
  }
}
```

### Any client over Streamable HTTP

Run one shared server that every client connects to:

```bash
WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp http     # → http://127.0.0.1:3000/mcp
claude mcp add --transport http whatsapp http://127.0.0.1:3000/mcp
```

HTTP mode is stateless and scales without session affinity. `GET /healthz` reports liveness. Over HTTP,
inbound messages are read with `whatsapp_get_updates`; push delivery (channels) is a stdio feature.

To expose the server beyond localhost you must set all three of the following. Without them it refuses
to start on a non-loopback interface:

```bash
MCP_HTTP_HOST=0.0.0.0 \
MCP_HTTP_ALLOWED_HOSTS=wa.example.internal \
MCP_HTTP_BEARER_TOKEN="$(openssl rand -hex 32)" \
npx -y whatsapp-agents-mcp http
```

Clients then send `Authorization: Bearer <token>`.

## Tools

| Tool | What it does | Hints |
|---|---|---|
| `whatsapp_get_updates` | Inbound messages (and optionally delivery/read receipts) newer than `cursor`. `wait_seconds` long-polls. Returns `next_cursor`. | read-only |
| `whatsapp_send_text` | Send text (≤ 4096 chars), optionally quoting a message or with a link preview. `to` defaults to the last sender. | open-world |
| `whatsapp_send_media` | Upload a local file and send it as an image, audio, video, document or sticker. Checks the platform's size and type limits first. | open-world |
| `whatsapp_mark_read` | Blue ticks, plus an optional typing indicator. | idempotent |
| `whatsapp_download_media` | Save an attachment, verify its SHA-256, and return images inline so the model can see them. | idempotent |
| `whatsapp_delete_media` | Delete media from the platform. | destructive |

Every tool has typed input and output schemas and returns `structuredContent`. Failures come back as
`isError` results that say what to do, for example *"an agent can only message its creator"* or
*"rate limited, wait and retry"*.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `WHATSAPP_API_TOKEN` | **required** | Your agent's API key. |
| `WHATSAPP_ALLOWED_SENDERS` | none | Comma-separated `user:<id>` values, or `*` for anyone. Merged with accounts approved by `pair`. |
| `WHATSAPP_START_FROM` | `new` | `new` ignores messages received before the first run; `all` replays the platform's 30-day backlog. |
| `WHATSAPP_FILE_ROOTS` | current directory | Comma-separated folders that `send_media` may read from. Downloads go to `<first folder>/whatsapp-media`. |
| `WHATSAPP_STATE_DIR` | `~/.whatsapp-agents-mcp` | Offset, cursor, approved senders and contact names (file mode 600; keyed by a hash of the token, never the token itself). |
| `WHATSAPP_BACKGROUND_POLL` | on for HTTP and channel, off for plain stdio | Poll continuously instead of only when `whatsapp_get_updates` is called. |
| `WHATSAPP_PERMISSION_RELAY` | `0` | Relay Claude Code permission prompts to WhatsApp (channel mode). |
| `WHATSAPP_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. JSON lines on stderr; stdout is reserved for MCP. |
| `WHATSAPP_API_BASE_URL` | `https://api.whatsapp.com/agent/v1` | Override for testing. |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` / `MCP_HTTP_PATH` | `127.0.0.1` / `3000` / `/mcp` | HTTP listener; `--host` and `--port` override them. |
| `MCP_HTTP_BEARER_TOKEN` | none | Require this bearer token (at least 16 characters). |
| `MCP_HTTP_ALLOWED_HOSTS` / `MCP_HTTP_ALLOWED_ORIGINS` | none | Extra accepted `Host` names and `Origin` hostnames. |

### CLI

```text
whatsapp-agents-mcp [stdio] [--channel]       Serve MCP over stdio (default)
whatsapp-agents-mcp http [--host H] [--port P]
whatsapp-agents-mcp pair                      Approve the WhatsApp account that may reach the model
whatsapp-agents-mcp --help | --version
```

## Security

- **Sender gating.** Messages from senders you haven't approved are withheld and never reach the model.
  An open chat line into an AI agent is a prompt-injection vector, and with permission relay on,
  whoever can reply can approve tool use.
- **File sandbox.** `whatsapp_send_media` only reads inside `WHATSAPP_FILE_ROOTS`. Paths are resolved
  through symlinks, so `..` and links can't escape.
- **Token handling.** The API key is only sent to the platform's own hosts, is never logged, and is never
  written to the state file.
- **HTTP.** The server binds to loopback by default and validates `Host` and `Origin`. On any other
  interface it requires both a bearer token (compared in constant time) and an allowlist of host names.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## How it works

- **One poller per agent.** The platform lets only one long poll run per agent, and a newer one replaces
  the older with a 409. So a single in-process `UpdateFeed` owns `GET /updates`, and every tool, channel
  and HTTP request reads from it.
- **No lost or duplicated messages.** The first run starts at `offset=0` and filters by time, rather than
  repeating offset-less polls, which the manual warns can miss messages. `next_offset` is persisted, a 204
  re-polls the same offset, and message ids are de-duplicated.
- **Rate limits.** Client-side rolling 60-second windows: 12/min for sends, statuses and each media method;
  15/min for polls. A 429 triggers backoff with jitter.
- **Retries that never double-send.** A send is retried only on 429, or on 503 with code `131016`
  (definitely not sent). After a 500, a reset or a timeout, delivery is unknown, so the tool reports that
  instead of resending. Sends are serialized, because concurrent sends to one recipient can arrive out of
  order.
- **Channel handshake.** Claude Code only registers channels on the 2025 handshake, so channel mode serves
  exactly that era. Clients that probe for the newer protocol fall back to it automatically, and a test
  covers this.

## Troubleshooting

- **No messages arrive.** Look for `withheld message from unapproved sender` on stderr, then run `pair` or
  set `WHATSAPP_ALLOWED_SENDERS`.
- **Messages go missing, or you see `409` / "another process is polling".** Two processes are polling the
  same agent, for example `--channel` registered at user scope, so every session starts a copy. Keep
  channel mode in one dedicated folder (see above), or run a single shared HTTP server.
- **`400` with error code `100` on every call.** The API key was rotated or revoked; regenerate it in
  WhatsApp.
- **The channel never shows messages.** Check that you launched with
  `--dangerously-load-development-channels server:<name>` and that `<name>` matches your config. Then try
  `MCP_PROTOCOL_NEGOTIATION=legacy claude …`.

## Development

```bash
git clone https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp.git
cd whatsapp-agents-mcp
npm install          # also builds dist/
npm run typecheck
npm test             # unit, in-memory MCP, HTTP and stdio-binary tests
npm run inspect      # open the MCP Inspector against the built server
```

The tests run against [`test/helpers/fakeWhatsApp.ts`](test/helpers/fakeWhatsApp.ts), an in-memory
implementation of the WhatsApp Agent Platform API: offsets, 204s, error codes and the media URL flow.
Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Abdurrehman Subhani
