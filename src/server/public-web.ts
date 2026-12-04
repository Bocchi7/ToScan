import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { parseWebUrl } from '../link-import.ts';
import type { ReadFailureCode } from '../contracts.ts';

export class ReadError extends Error {
  readonly code: ReadFailureCode;
  constructor(code: ReadFailureCode) {
    super(code);
    this.code = code;
  }
}

const special = new BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) special.addSubnet(prefix, bits, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [prefix, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  special.addSubnet(prefix, bits, 'ipv6');
}

export function publicAddress(address: string) {
  if (isIP(address) === 4) return !special.check(address, 'ipv4');
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

export interface WebResource {
  url: string;
  body: Buffer;
  contentType: string;
  /** Only response headers needed by the isolated browser, never Set-Cookie. */
  renderHeaders?: Record<string, string>;
}

/** Connect to the address we actually validated. Keep the URL hostname for Host and TLS. */
export async function readPublicResource(address: string, signal: AbortSignal, maxBytes: number): Promise<WebResource> {
  let url = parseWebUrl(address);
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    if (!url) throw new ReadError('BLOCKED_URL');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const targets = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
    if (!targets.length || !targets.every(target => publicAddress(target.address))) throw new ReadError('BLOCKED_URL');
    signal.throwIfAborted();
    const target = targets[0];
    const transport = url.protocol === 'https:' ? https : http;
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const options: http.RequestOptions & { autoSelectFamily: boolean } = {
        agent: false, signal, family: target.family, autoSelectFamily: false,
        lookup: (_name, _options, callback) => callback(null, target.address, target.family),
        headers: { 'accept-encoding': 'identity', 'user-agent': 'ToScan/0.1' },
      };
      const req = transport.get(url!, options, resolve);
      req.on('error', reject);
    });
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        url = parseWebUrl(new URL(response.headers.location, url).href);
        continue;
      }
      if (status === 401 || status === 403) throw new ReadError('LOGIN_REQUIRED');
      if (status < 200 || status >= 300 || Number(response.headers['content-length']) > maxBytes ||
          (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
        throw new ReadError('FETCH_FAILED');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > maxBytes) throw new ReadError('FETCH_FAILED');
        chunks.push(chunk);
      }
      const renderHeaders: Record<string, string> = {};
      for (const name of ['content-security-policy', 'access-control-allow-origin', 'x-content-type-options',
        'cross-origin-resource-policy', 'cross-origin-embedder-policy']) {
        const value = response.headers[name];
        if (typeof value === 'string') renderHeaders[name] = value;
      }
      return { url: url.href, contentType: response.headers['content-type'] ?? '', body: Buffer.concat(chunks), renderHeaders };
    } finally {
      response.destroy();
    }
  }
  throw new ReadError('FETCH_FAILED');
}
