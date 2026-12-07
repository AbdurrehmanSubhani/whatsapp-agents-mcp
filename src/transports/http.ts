import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  OAuthError,
  OAuthErrorCode,
  originValidationResponse,
  verifyBearerToken,
  type AuthInfo,
} from '@modelcontextprotocol/server';
import { ConfigError } from '../config.js';
import { createWhatsAppServer, type ServerDeps } from '../server.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';

export interface HttpOptions {
  host: string;
  port: number;
  backgroundPoll: boolean;
}

export interface RunningHttp {
  url: string;
  close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Streamable HTTP endpoint. `createMcpHandler` serves 2026-07-28 clients and, by default,
 * 2025-era clients statelessly (one server instance per request), so no session state is
 * kept here. Inbound messages are read with `whatsapp_get_updates`; push delivery
 * (channels) is a stdio-only Claude Code feature.
 */
export async function startHttp(deps: ServerDeps, o: HttpOptions): Promise<RunningHttp> {
  const { config, feed, logger } = deps;
  const { path: mcpPath, bearerToken } = config.http;
  const loopback = LOOPBACK.has(o.host);

  if (!loopback && !bearerToken) {
    throw new ConfigError(`Refusing to listen on ${o.host} without MCP_HTTP_BEARER_TOKEN: anyone on the network could use your WhatsApp agent.`);
  }
  if (!loopback && config.http.allowedHosts.length === 0) {
    throw new ConfigError(`Listening on ${o.host} requires MCP_HTTP_ALLOWED_HOSTS (the Host names clients will use), for DNS-rebinding protection.`);
  }
  const allowedHosts = [...(loopback ? localhostAllowedHostnames() : []), ...config.http.allowedHosts];
  const allowedOrigins = [...localhostAllowedOrigins(), ...config.http.allowedOrigins];
  const verifier = bearerToken ? staticTokenVerifier(bearerToken) : undefined;

  const mcp = createMcpHandler(() => createWhatsAppServer(deps), {
    onerror: (e) => logger.error('mcp handler error', { error: e.message }),
  });

  const app = {
    fetch: async (request: Request): Promise<Response> => {
      const rejected = hostHeaderValidationResponse(request, allowedHosts) ?? originValidationResponse(request, allowedOrigins);
      if (rejected) return rejected;

      const { pathname } = new URL(request.url);
      if (pathname === '/healthz' && request.method === 'GET') {
        return Response.json({ status: 'ok', name: SERVER_NAME, version: SERVER_VERSION, polling: feed.backgroundRunning });
      }
      if (pathname !== mcpPath) return new Response('Not Found', { status: 404 });

      let authInfo: AuthInfo | undefined;
      if (verifier) {
        try {
          authInfo = await verifyBearerToken(request.headers.get('authorization'), { verifier });
        } catch (e) {
          return bearerAuthChallengeResponse(e);
        }
      }
      return mcp.fetch(request, authInfo ? { authInfo } : undefined);
    },
  };

  const node = toNodeHandler(app, { onerror: (e) => logger.error('http adapter error', { error: e.message }) });
  const server: HttpServer = createServer((req, res) => void node(req, res));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  if (o.backgroundPoll) feed.start();
  const addr = server.address() as AddressInfo;
  const hostPart = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
  const url = `http://${hostPart}:${addr.port}${mcpPath}`;
  logger.info('http server ready', { url, auth: verifier ? 'bearer' : 'none', backgroundPoll: o.backgroundPoll });

  return {
    url,
    close: async () => {
      await feed.stop();
      await mcp.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** Verifier for a single static bearer token, compared in constant time. */
function staticTokenVerifier(expected: string) {
  const want = createHash('sha256').update(expected).digest();
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const got = createHash('sha256').update(token).digest();
      if (!timingSafeEqual(want, got)) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid bearer token');
      return { token, clientId: 'static-token', scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    },
  };
}
