# WhatsApp MCP Server: connect any AI agent to WhatsApp

[![npm version](https://img.shields.io/npm/v/whatsapp-agents-mcp.svg)](https://www.npmjs.com/package/whatsapp-agents-mcp)
[![CI](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/node/v/whatsapp-agents-mcp.svg)](https://nodejs.org)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.AbdurrehmanSubhani%2Fwhatsapp--agents--mcp-6E56CF)](https://registry.modelcontextprotocol.io/v0.1/servers?search=whatsapp-agents-mcp)

**whatsapp-agents-mcp** is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for the
**WhatsApp Agent Platform**. It gives any MCP-compatible AI agent or app the ability to read and send
WhatsApp messages, photos, voice notes and documents through your own WhatsApp agent. That includes
desktop assistants, IDEs, coding agents, CLIs and your own agents built on an MCP SDK.

Message your agent from your phone and have an AI answer, get notified when a long task finishes, or let
an agent send you files, all over the standard MCP interface.

```bash
npx -y whatsapp-agents-mcp --help
```

> Unofficial community project. Not affiliated with, endorsed by or sponsored by WhatsApp or Meta.
> "WhatsApp" is a trademark of its owner.

## Features

- **Two-way WhatsApp messaging for AI agents:** text, images, audio and voice notes, video, documents,
  stickers, reactions, quoted replies, read receipts and typing indicators.
- **Works with any MCP client:** standard tools with typed input and output schemas, served over **stdio**
  and **Streamable HTTP**. Both transports serve clients on the current `2026-07-28` MCP spec and on the
  older `initialize`-based protocol.
- **Live push (optional):** inbound messages can be pushed straight into an open session in clients that
  support MCP push channels, with optional tool-approval from your phone.
- **Safe by default:** only approved senders reach the model, file access is limited to the folders you
  choose, and the HTTP transport binds to localhost with DNS-rebinding protection and optional bearer auth.
- **Follows the platform manual:** one poller per agent, persisted offsets, client-side rate limits, and
  retries that never send a message twice.
- **Production-grade:** TypeScript, the official MCP SDK v2, and 45 tests covering an in-memory fake of
  the WhatsApp API, HTTP, and the real binary over stdio.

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
3. **Add the server to your MCP client** using one of the sections below, then ask your agent to
   *"check my WhatsApp"* or *"send me the summary on WhatsApp"*.

## Add it to your MCP client

The server is a standard stdio MCP server started with `npx -y whatsapp-agents-mcp`. It needs one
environment variable, `WHATSAPP_API_TOKEN`. Any client that can launch a stdio server, or connect to a
Streamable HTTP endpoint, can use it.

### JSON `mcpServers` config

Most MCP clients read this shape, including desktop assistants, Cursor, Windsurf, Cline and Gemini CLI.
Put it in the client's MCP config file:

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

### VS Code

Add this to `.vscode/mcp.json`. VS Code prompts for the key and never stores it in the file:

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

### TOML config (Codex CLI and similar)

```toml
[mcp_servers.whatsapp]
command = "npx"
args = ["-y", "whatsapp-agents-mcp"]
env = { WHATSAPP_API_TOKEN = "your-key" }
```

### Command-line clients

Clients with an `mcp add` command take the same pieces. For example:

```bash
claude mcp add -s user whatsapp -e WHATSAPP_API_TOKEN=your-key -- npx -y whatsapp-agents-mcp
```

### Your own agent (MCP SDK)

```ts
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const client = new Client({ name: 'my-agent', version: '1.0.0' });
await client.connect(new StdioClientTransport({
  command: 'npx',
  args: ['-y', 'whatsapp-agents-mcp'],
  env: { WHATSAPP_API_TOKEN: process.env.WHATSAPP_API_TOKEN! },
}));
const { structuredContent } = await client.callTool({ name: 'whatsapp_get_updates', arguments: { wait_seconds: 25 } });
```

### Any client over Streamable HTTP

Run one shared server that every client or agent connects to:

```bash
WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp http     # → http://127.0.0.1:3000/mcp
```

Point your client at `http://127.0.0.1:3000/mcp`. HTTP mode is stateless and scales without session
affinity. `GET /healthz` reports liveness.

To expose the server beyond localhost, for example to a hosted agent, you must set all three of the
following. Without them it refuses to start on a non-loopback interface:

```bash
MCP_HTTP_HOST=0.0.0.0 \
MCP_HTTP_ALLOWED_HOSTS=wa.example.com \
MCP_HTTP_BEARER_TOKEN="$(openssl rand -hex 32)" \
npx -y whatsapp-agents-mcp http
```

Clients then send `Authorization: Bearer <token>`. For an internet-facing deployment, put it behind
HTTPS (a reverse proxy or tunnel).

## Live push: always-connected sessions

With plain MCP tools, the agent checks for new messages by calling `whatsapp_get_updates`. Its
`wait_seconds` parameter long-polls, so an agent loop can wait for the next message cheaply.

Some clients also accept **server-pushed messages**. Run the server with `--channel` and it pushes each
inbound WhatsApp message into the open session as it arrives, so you can talk to your agent from your
phone. Today this is implemented for [Claude Code channels](https://code.claude.com/docs/en/channels),
a research preview:

```bash
mkdir -p ~/whatsapp-channel && cd ~/whatsapp-channel
claude mcp add -s local whatsapp -e WHATSAPP_API_TOKEN=your-key -- npx -y whatsapp-agents-mcp --channel
claude --dangerously-load-development-channels server:whatsapp
```

- Use a dedicated folder and run only **one** push session per agent (see
  [Troubleshooting](#troubleshooting)).
- To approve tool use from WhatsApp (`yes abcde` / `no abcde`), add `-e WHATSAPP_PERMISSION_RELAY=1`.
- Push mode speaks the 2025 handshake, which is what that client requires for channels. Clients that
  probe for newer protocol versions fall back automatically.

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
| `WHATSAPP_BACKGROUND_POLL` | on for HTTP and push mode, off for plain stdio | Poll continuously instead of only when `whatsapp_get_updates` is called. |
| `WHATSAPP_PERMISSION_RELAY` | `0` | Relay tool-approval prompts to WhatsApp (push mode). |
| `WHATSAPP_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. JSON lines on stderr; stdout is reserved for MCP. |
| `WHATSAPP_API_BASE_URL` | `https://api.whatsapp.com/agent/v1` | Override for testing. |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` / `MCP_HTTP_PATH` | `127.0.0.1` / `3000` / `/mcp` | HTTP listener; `--host` and `--port` override them. |
| `MCP_HTTP_BEARER_TOKEN` | none | Require this bearer token (at least 16 characters). |
| `MCP_HTTP_ALLOWED_HOSTS` / `MCP_HTTP_ALLOWED_ORIGINS` | none | Extra accepted `Host` names and `Origin` hostnames. |

### CLI

```text
whatsapp-agents-mcp [stdio] [--channel]       Serve MCP over stdio (default); --channel enables live push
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
  the older with a 409. So a single in-process `UpdateFeed` owns `GET /updates`, and every tool, push
  session and HTTP request reads from it.
- **No lost or duplicated messages.** The first run starts at `offset=0` and filters by time, rather than
  repeating offset-less polls, which the manual warns can miss messages. `next_offset` is persisted, a 204
  re-polls the same offset, and message ids are de-duplicated.
- **Rate limits.** Client-side rolling 60-second windows: 12/min for sends, statuses and each media method;
  15/min for polls. A 429 triggers backoff with jitter.
- **Retries that never double-send.** A send is retried only on 429, or on 503 with code `131016`
  (definitely not sent). After a 500, a reset or a timeout, delivery is unknown, so the tool reports that
  instead of resending. Sends are serialized, because concurrent sends to one recipient can arrive out of
  order.

## Troubleshooting

- **No messages arrive.** Look for `withheld message from unapproved sender` on stderr, then run `pair` or
  set `WHATSAPP_ALLOWED_SENDERS`.
- **Messages go missing, or you see `409` / "another process is polling".** Two processes are polling the
  same agent, for example a push-mode server registered globally, so every session starts a copy. Run
  push mode in one place only, or run a single shared HTTP server for all clients.
- **`400` with error code `100` on every call.** The API key was rotated or revoked; regenerate it in
  WhatsApp.
- **Push mode never shows messages.** Check that your client has push channels enabled for this server
  (for Claude Code: `--dangerously-load-development-channels server:<name>`, where `<name>` matches your
  config). Then try `MCP_PROTOCOL_NEGOTIATION=legacy`.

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
