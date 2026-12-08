/** Host names that only reach this machine. `URL.hostname` keeps the brackets on IPv6. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.has(hostname.toLowerCase());
}

/**
 * Where the API key may be sent: https anywhere, or plain http to this machine (tests and local
 * mocks). Returns a reason when `url` is not acceptable.
 */
export function insecureUrlReason(url: string): string | undefined {
  const u = new URL(url);
  if (u.protocol === 'https:') return undefined;
  if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return undefined;
  return `${u.origin} must use https: the API key would be sent unencrypted.`;
}
