<div align="center">

<img src="https://raw.githubusercontent.com/AbdurrehmanSubhani/whatsapp-agents-mcp/main/assets/hero.svg" alt="whatsapp-agents-mcp: connect any AI agent to WhatsApp. A phone shows an agent confirming a deploy, sending release notes and asking for approval." width="100%">

# whatsapp-agents-mcp

**Connect any AI agent to WhatsApp.** An open-source [MCP](https://modelcontextprotocol.io) server that
lets your agents message you, send you files and ask for your approval on WhatsApp, and lets you reply
from your phone.

[![npm version](https://img.shields.io/npm/v/whatsapp-agents-mcp?color=25D366&label=npm)](https://www.npmjs.com/package/whatsapp-agents-mcp)
[![npm downloads](https://img.shields.io/npm/dm/whatsapp-agents-mcp?color=25D366)](https://www.npmjs.com/package/whatsapp-agents-mcp)
[![CI](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/actions/workflows/ci.yml)
[![MCP Registry](https://img.shields.io/badge/MCP_Registry-listed-7C5CFF)](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.AbdurrehmanSubhani/whatsapp-agents-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/AbdurrehmanSubhani/whatsapp-agents-mcp?style=social)](https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp/stargazers)

[**Quick start**](#quick-start) · [**Use cases**](#what-you-can-do) · [**Setup by client**](#setup-by-client) · [**Tools**](#tools) · [**FAQ**](#faq)

</div>

```bash
npx -y whatsapp-agents-mcp
```

Run it in a terminal. It asks for your agent's API key, pairs your phone, and adds itself to the agents
you pick: Claude Code, Codex, OpenCode, Cursor, VS Code, Gemini CLI, Claude Desktop, Windsurf, Zed,
GitHub Copilot CLI and 15 more. Prefer editing config files yourself? See
[Setup by client](#setup-by-client).

## Table of contents

- [Why](#why)
- [What you can do](#what-you-can-do)
- [Quick start](#quick-start)
- [Setup by client](#setup-by-client)
- [Receiving messages: pull or push](#receiving-messages-pull-or-push)
- [Tools](#tools)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Security](#security)
- [FAQ](#faq)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## Why

Your agents already run long jobs, watch builds and write reports, but they can only reach you through
a terminal or a chat tab. WhatsApp is the app you actually check. This server gives every MCP-compatible
agent a real WhatsApp line, built on the official **WhatsApp Agent Platform** API: no web-scraping and no
unofficial clients.

- **One-command setup:** `npx -y whatsapp-agents-mcp` saves your key, pairs your phone and registers the
  server in 25 agent clients.
- **Two-way:** text, images, voice notes, video, documents, stickers, reactions, quoted replies, read
  receipts and typing indicators.
- **Any client, every transport:** stdio and Streamable HTTP, each serving clients on the current
  `2026-07-28` MCP spec and on older ones.
- **Live push:** in Claude Code, your messages appear in an open session as they arrive. Every other
  client reads them with a tool call ([pull or push](#receiving-messages-pull-or-push)).
- **Approve from your phone:** reply `yes abcde` to let the agent run a command.
- **Safe by default:** sender allowlist, sandboxed file access, localhost-only HTTP with
  DNS-rebinding protection and optional bearer auth.
- **Production-grade:** TypeScript, the official MCP SDK v2, and 60 tests, including the real binary
  over stdio and the setup wizard driven through a real terminal.

## What you can do

| You say to your agent | What happens on WhatsApp |
|---|---|
| *"Ping me on WhatsApp when the migration finishes."* | A message on your phone the moment it's done, with the result. |
| *"Send me today's PR summary."* | A short digest, formatted for mobile. |
| *"Export the report as PDF and send it to me."* | The file arrives as a WhatsApp document. |
| *(you, from your phone)* "What failed in last night's run?" | The agent reads the logs and answers in the chat. |
| *(you, from your phone)* a whiteboard photo: "turn this into tickets" | The agent downloads the image, reads it and gets to work. |
| *Agent:* "Deploy to staging? Reply `yes kqzmt`" | You approve or deny risky actions with a reply. |

## Quick start

You need **Node.js 22+** and a WhatsApp agent. It takes about two minutes.

**1. Create an agent and copy its API key.** In WhatsApp, open **Settings → Agents → Create an agent**,
then the agent's **Chat info → API key**.

**2. Run setup in a terminal:**

```bash
npx -y whatsapp-agents-mcp
```

It walks you through three steps:

- Paste the API key. It's checked with WhatsApp and saved in your OS keychain (macOS Keychain, Windows
  Credential Manager or the Linux Secret Service). Agent configs never contain it.
- Pair your phone by sending a six-digit code to your agent. Only paired accounts can reach your agents.
- Pick your agents from a list, with the ones installed on your machine already ticked. Where an agent
  has an official command, setup uses it (`claude mcp add`, `codex mcp add`). Every other agent's config
  is written by [add-mcp](https://github.com/neon-solutions/add-mcp).

**3. Restart your agent and ask it** *"send me a WhatsApp message saying hi"*.

Re-run setup any time to add more agents or change the key. To script it, for example in a dotfiles repo
or CI:

```bash
WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp setup --client claude-code --client codex --yes
```

No MCP client handy? Try the tools in your browser with the official MCP Inspector:

```bash
npx @modelcontextprotocol/inspector -e WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp stdio
```

## Setup by client

`setup` does all of this for you. To configure a client by hand, add a standard stdio MCP server: your
client launches it with `npx -y whatsapp-agents-mcp` and talks to it over stdin/stdout. If you ran
`setup`, the key is already saved and `WHATSAPP_API_TOKEN` is optional; otherwise set it in the client's
config as shown below.

Supported `--client` ids: `claude-code`, `codex`, `opencode`, `cursor`, `vscode`, `gemini-cli`,
`claude-desktop`, `windsurf`, `zed`, `github-copilot-cli`, `cline`, `cline-cli`, `goose`, `kiro-cli`,
`antigravity`, `grok-build`, `factory-droid`, `junie`, `kilo-code`, `kimi-code`, `hermes`, `pi`,
`mcporter`, `mastracode`, `fx`.

<details open>
<summary><b>JSON <code>mcpServers</code> config: desktop assistants, Cursor, Windsurf, Cline, Gemini CLI</b></summary>

Put this in your client's MCP config file. For example, Cursor reads `~/.cursor/mcp.json`, and Gemini
CLI reads `~/.gemini/settings.json`.

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "npx",
      "args": ["-y", "whatsapp-agents-mcp@2"],
      "env": { "WHATSAPP_API_TOKEN": "your-key" }
    }
  }
}
```

</details>

<details>
<summary><b>VS Code (agent mode)</b></summary>

Add this to `.vscode/mcp.json`. VS Code prompts for the key and keeps it out of the file:

```json
{
  "inputs": [{ "type": "promptString", "id": "wa-token", "description": "WhatsApp agent API key", "password": true }],
  "servers": {
    "whatsapp": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "whatsapp-agents-mcp@2"],
      "env": { "WHATSAPP_API_TOKEN": "${input:wa-token}" }
    }
  }
}
```

</details>

<details>
<summary><b>TOML config: Codex CLI and similar</b></summary>

```toml
[mcp_servers.whatsapp]
command = "npx"
args = ["-y", "whatsapp-agents-mcp@2"]
env = { WHATSAPP_API_TOKEN = "your-key" }
```

</details>

<details>
<summary><b>Command-line clients with <code>mcp add</code></b></summary>

```bash
claude mcp add -s user whatsapp -e WHATSAPP_API_TOKEN=your-key -- npx -y whatsapp-agents-mcp@2
```

</details>

<details>
<summary><b>Your own agent (MCP TypeScript SDK)</b></summary>

```ts
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const client = new Client({ name: 'my-agent', version: '1.0.0' });
await client.connect(new StdioClientTransport({
  command: 'npx',
  args: ['-y', 'whatsapp-agents-mcp@2'],
  env: { WHATSAPP_API_TOKEN: process.env.WHATSAPP_API_TOKEN! },
}));

// Wait up to 25s for the next message, then answer it.
const { structuredContent } = await client.callTool({ name: 'whatsapp_get_updates', arguments: { wait_seconds: 25 } });
await client.callTool({ name: 'whatsapp_send_text', arguments: { text: 'Got it' } });
```

</details>

<details>
<summary><b>Any client over Streamable HTTP (shared or hosted)</b></summary>

Run one server that every client or agent connects to:

```bash
WHATSAPP_API_TOKEN=your-key npx -y whatsapp-agents-mcp http     # → http://127.0.0.1:3000/mcp
```

Even on localhost, clients must authenticate: any local process or user can reach a loopback port. With
no `MCP_HTTP_BEARER_TOKEN` set, the server generates a token on first start, saves it to
`~/.whatsapp-agents-mcp/http-token` (mode 600) and reuses it. Clients send it as a header:

```bash
cat ~/.whatsapp-agents-mcp/http-token    # then send: Authorization: Bearer <that token>
```

`MCP_HTTP_NO_AUTH=1` turns authentication off. It only works on loopback, and only makes sense where
nothing else runs on the machine.

HTTP mode is stateless and scales without session affinity, and `GET /healthz` reports liveness. To
expose it beyond localhost you must set all three of the following. Without them it refuses to start on
a non-loopback interface:

```bash
MCP_HTTP_HOST=0.0.0.0 \
MCP_HTTP_ALLOWED_HOSTS=wa.example.com \
MCP_HTTP_BEARER_TOKEN="$(openssl rand -hex 32)" \
npx -y whatsapp-agents-mcp http
```

Clients then send `Authorization: Bearer <token>`. For an internet-facing deployment, put it behind
HTTPS.

</details>

## Receiving messages: pull or push

The WhatsApp Agent Platform has no webhooks. Its only way to receive messages is the long-poll endpoint
`GET /agent/v1/updates`: the request stays open and returns as soon as a message arrives, or after at
most 25 seconds with nothing. This server keeps that single poll open for you. What differs is how a
message then reaches your agent:

| | Pull (default) | Push (`--channel`) |
|---|---|---|
| How the agent gets your message | It calls `whatsapp_get_updates`, which can wait up to 25 s per call | The server injects it into the open session |
| Your reply is seen | Only while the agent is working and checks for it | Within seconds, even when the session is idle |
| Works in | Every MCP client | Claude Code in a terminal ([channels](https://code.claude.com/docs/en/channels), research preview) |
| Good for | Notifications, reports, sending files, approvals during a task | Chatting with a session from your phone, back and forth |

`setup` registers pull mode, which works everywhere.

### Pull mode: getting the agent to wait for your reply

The agent only sees a reply when it calls `whatsapp_get_updates`, so once its turn ends, a reply you send
afterwards waits until the next time it checks. If you want an answer from your phone in the middle of a
task, ask for it, for example *"message me on WhatsApp and wait for my reply"*. The agent then keeps
calling `whatsapp_get_updates` with `wait_seconds` until your reply arrives.

### Push mode in Claude Code

Run push in its own folder, so it doesn't change your other sessions:

```bash
mkdir -p ~/whatsapp-channel && cd ~/whatsapp-channel
claude mcp add -s local whatsapp -- npx -y whatsapp-agents-mcp@2 --channel
claude --dangerously-load-development-channels server:whatsapp
```

The key comes from your keychain (run `setup` first). A local-scope entry
[takes precedence](https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence) over the
user-scope one that `setup` added, so only sessions in this folder use push. What push needs:

- **Claude Code in an interactive terminal.** Having `--channel` in the server's config isn't enough: the
  session must also be started with `--dangerously-load-development-channels server:whatsapp`, and Claude
  Code ignores that flag with `-p` or the Agent SDK. The Claude desktop app runs Claude Code in that
  non-interactive (stream-json) mode, so its sessions don't receive pushes; use pull mode there.
- **A claude.ai or Anthropic Console login.** Channels are not available on Amazon Bedrock, Google Cloud
  or Microsoft Foundry.
- **On Team and Enterprise plans, an admin must turn channels on** (`channelsEnabled`). Individual Pro,
  Max and Ultra accounts don't need this.
- **One push session per WhatsApp agent.** The platform allows one open poll per agent. Two sessions
  polling the same agent take turns and each sees only some messages.

Add `-e WHATSAPP_PERMISSION_RELAY=1` to the `claude mcp add` line to approve the agent's tool use from
WhatsApp.

Other clients will get push once they support a server-to-session message channel. Until then, use pull
mode.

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

## How it works

```mermaid
flowchart LR
  you["You on WhatsApp"] <-->|messages · files · approvals| wa["WhatsApp Agent Platform<br/>API v1"]
  wa <-->|long-poll + send| mcp["whatsapp-agents-mcp"]
  mcp <-->|"MCP: stdio · Streamable HTTP · push"| agents["Any MCP client or agent"]
```

- **One poller per agent.** The platform lets only one long poll run per agent, and a newer one replaces
  the older with a 409. So a single in-process feed owns `GET /updates`, and every tool, push session and
  HTTP request reads from it.
- **No lost or duplicated messages.** Offsets are persisted, an empty poll (204) re-polls the same
  offset, message ids are de-duplicated, and the first run filters old backlog by time.
- **Rate limits.** Client-side rolling 60-second windows: 12/min for sends, statuses and each media method;
  15/min for polls. A 429 triggers backoff with jitter.
- **Retries that never double-send.** A send is retried only on 429, or on 503 with code `131016`
  (definitely not sent). When delivery is unknown, the tool says so instead of resending.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `WHATSAPP_API_TOKEN` | key saved by `setup` | Your agent's API key. Overrides the saved key when set. |
| `WHATSAPP_API_TOKEN_FILE` | none | Path to a file containing the key, for Docker or CI secrets. Used when `WHATSAPP_API_TOKEN` is unset. |
| `WHATSAPP_DISABLE_KEYCHAIN` | `0` | Set to `1` to never read or write the OS keychain. |
| `WHATSAPP_ALLOWED_SENDERS` | none | Comma-separated `user:<id>` values, or `*` for anyone. Merged with accounts approved by `pair`. |
| `WHATSAPP_START_FROM` | `new` | `new` ignores messages received before the first run; `all` replays the platform's 30-day backlog. |
| `WHATSAPP_FILE_ROOTS` | current directory (`<state dir>/files` if that's `/` or your home folder) | Comma-separated folders that `send_media` may read from. Hidden files and folders inside them are never sent. Downloads go to `<first folder>/whatsapp-media`. |
| `WHATSAPP_STATE_DIR` | `~/.whatsapp-agents-mcp` | Offsets, approved senders and contact names, plus `credentials.json` when no keychain is available. Files are mode 600. |
| `WHATSAPP_BACKGROUND_POLL` | on for HTTP and push mode, off for plain stdio | Poll continuously instead of only when `whatsapp_get_updates` is called. |
| `WHATSAPP_PERMISSION_RELAY` | `0` | Relay tool-approval prompts to WhatsApp (push mode). Refused with `WHATSAPP_ALLOWED_SENDERS=*`. |
| `WHATSAPP_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. JSON lines on stderr; stdout is reserved for MCP. |
| `WHATSAPP_API_BASE_URL` | `https://api.whatsapp.com/agent/v1` | Override for testing. Must be `https`, except on localhost. |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` / `MCP_HTTP_PATH` | `127.0.0.1` / `3000` / `/mcp` | HTTP listener; `--host` and `--port` override them. |
| `MCP_HTTP_BEARER_TOKEN` | generated into `<state dir>/http-token` on loopback | Require this bearer token (at least 16 characters). Required on any other interface. |
| `MCP_HTTP_NO_AUTH` | `0` | Set to `1` to serve loopback with no token. Refused on any other interface. |
| `MCP_HTTP_ALLOWED_HOSTS` / `MCP_HTTP_ALLOWED_ORIGINS` | none | Extra accepted `Host` names and `Origin` hostnames. |

```text
whatsapp-agents-mcp                           In a terminal: setup. Launched by an MCP client: stdio server.
whatsapp-agents-mcp setup [--client <id>]... [--yes] [--skip-pair] [--insecure-storage]
whatsapp-agents-mcp stdio [--channel]         Serve MCP over stdio; --channel enables live push
whatsapp-agents-mcp http [--host H] [--port P]
whatsapp-agents-mcp pair                      Approve the WhatsApp account that may reach the model
whatsapp-agents-mcp logout                    Remove the saved API key (keychain and file)
whatsapp-agents-mcp --help | --version
```

## Security

- **Sender gating.** Messages from senders you haven't approved are withheld and never reach the model.
  An open chat line into an AI agent is a prompt-injection vector, and with permission relay on,
  whoever can reply can approve tool use. That is why permission relay refuses to start with
  `WHATSAPP_ALLOWED_SENDERS=*`.
- **File sandbox.** `whatsapp_send_media` only reads inside `WHATSAPP_FILE_ROOTS`. Paths are resolved
  through symlinks, so `..` and links can't escape. Hidden files and folders (`.env`, `.ssh/`, `.git/`)
  and the server's state folder are refused even inside a root, and the root never defaults to `/` or
  your home folder.
- **Token handling.** The key is looked up in this order: `WHATSAPP_API_TOKEN`, then
  `WHATSAPP_API_TOKEN_FILE`, then the OS keychain, then `~/.whatsapp-agents-mcp/credentials.json`
  (mode 600). That file is used only where no keychain exists, such as headless Linux, WSL or CI.
  `setup` stores the key in the keychain, as
  [MCP's local-server security guide](https://modelcontextprotocol.io/docs/tutorials/security/local-server-security)
  recommends, so agent configs never contain it. On Linux it requires the Secret Service and never uses
  the non-persistent kernel keyring. The key is only sent over https to the platform's own hosts and
  is never logged.
- **HTTP.** The server binds to loopback by default, validates `Host` and `Origin`, and requires a
  bearer token (compared in constant time) even on loopback, generating one when none is set. On any
  other interface it requires a configured token and an allowlist of host names.
- **Pinned launches.** `setup` registers `npx -y whatsapp-agents-mcp@2`, so a client launch never pulls
  in a new major version unasked. Releases are published from CI with npm trusted publishing and
  provenance.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## FAQ

<details>
<summary><b>Is this an official WhatsApp or Meta project?</b></summary>

No. It's an independent open-source project built on the public WhatsApp Agent Platform API. It is not
affiliated with, endorsed by or sponsored by WhatsApp or Meta.
</details>

<details>
<summary><b>Will this get my WhatsApp account banned?</b></summary>

It uses the official Agent Platform API with your agent's own API key. It doesn't automate WhatsApp Web
or use unofficial clients.
</details>

<details>
<summary><b>Can strangers message my agent and control my AI?</b></summary>

No. Only accounts you approve with `pair`, or list in `WHATSAPP_ALLOWED_SENDERS`, reach the model.
Everything else is withheld and logged. The platform also only lets an agent message its creator.
</details>

<details>
<summary><b>Which AI models and apps does it work with?</b></summary>

Any app that speaks MCP. MCP is an open standard, so the model behind the client doesn't matter.
</details>

<details>
<summary><b>Where is my API key stored? How do I change or remove it?</b></summary>

`setup` stores it in your OS keychain under the service `whatsapp-agents-mcp`, and registers agents
without the key. Where no keychain is available, it uses `~/.whatsapp-agents-mcp/credentials.json`,
readable only by your user. You can force that file with `setup --insecure-storage`, like
`gh auth login`.

To change the key, re-run `npx -y whatsapp-agents-mcp setup`. To remove it, run
`npx -y whatsapp-agents-mcp logout`. To remove everything, also delete `~/.whatsapp-agents-mcp` and the
`whatsapp` entry from your agents: for example `claude mcp remove whatsapp -s user`,
`codex mcp remove whatsapp`, or `npx add-mcp remove whatsapp -g` for the rest.

</details>

<details>
<summary><b>Can I run it on a server for a hosted agent?</b></summary>

Yes. Use `http` mode with a bearer token and an allowed-hosts list (see the Streamable HTTP section
above), and put it behind HTTPS.
</details>

## Troubleshooting

- **No messages arrive.** Look for `withheld message from unapproved sender` on stderr, then run `pair`
  or set `WHATSAPP_ALLOWED_SENDERS`.
- **Messages go missing, or you see `409` / "another process is polling".** Two processes are polling the
  same agent, for example a push-mode server registered globally, so every session starts a copy. Run
  push mode in one place only, or run a single shared HTTP server.
- **`400` with error code `100` on every call.** The API key was rotated or revoked; regenerate it in
  WhatsApp.
- **The agent doesn't see my reply.** In pull mode the agent only reads messages when it calls
  `whatsapp_get_updates`, so a reply sent after its turn ended waits until it checks again. Ask it to
  wait for your reply, or use [push mode](#push-mode-in-claude-code).
- **Push mode never shows messages.** Check that the session was started in a terminal with
  `--dangerously-load-development-channels server:whatsapp`, that the entry it loads has `--channel`
  (`claude mcp get whatsapp`), and, on Team or Enterprise, that channels are enabled. Then try
  `MCP_PROTOCOL_NEGOTIATION=legacy`. Sessions in the Claude desktop app can't receive pushes.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
git clone https://github.com/AbdurrehmanSubhani/whatsapp-agents-mcp.git
cd whatsapp-agents-mcp && npm install && npm test
```

Tests run against [`test/helpers/fakeWhatsApp.ts`](test/helpers/fakeWhatsApp.ts), an in-memory fake of
the WhatsApp Agent Platform API, so you never need a real key to contribute.

Built on the official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk).
Agent registration uses [add-mcp](https://github.com/neon-solutions/add-mcp), and the setup wizard uses
[@clack/prompts](https://github.com/bombshell-dev/clack).

**If this saves you time, a star helps other people find it.**

[![Star History Chart](https://api.star-history.com/svg?repos=AbdurrehmanSubhani/whatsapp-agents-mcp&type=Date)](https://star-history.com/#AbdurrehmanSubhani/whatsapp-agents-mcp&Date)

## License

[MIT](LICENSE) © Abdurrehman Subhani

<sub>WhatsApp is a trademark of its owner. This project is independent and not affiliated with, endorsed
by or sponsored by WhatsApp or Meta.</sub>
