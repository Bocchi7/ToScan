import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { parseWebUrl } from '../link-import.ts';
import type { ReadFailureCode } from '../contracts.ts';

export class ReadError extends Error {
  readonly code: ReadFailureCode;
  readonly browserSource?: string;
  readonly browserTarget?: string;
  readonly proposedSource?: string;
  constructor(code: ReadFailureCode, browserSource?: string, browserTarget?: string, proposedSource?: string) {
    super(code);
    this.code = code;
    this.browserSource = browserSource;
    this.browserTarget = browserTarget;
    this.proposedSource = proposedSource;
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

const unzip = promisify(gunzip);
const publicPolicyHosts = new Set(['www.bilibili.com', 'member.bilibili.com', 'activity.hdslb.com', 'i0.hdslb.com',
  'www.douyin.com', 'sf3-cdn-tos.douyinstatic.com', 'terms.alicdn.com', 'render.alipay.com',
  'st.music.163.com', 's5.music.126.net', 'y.music.163.com']);

/** Only re-resolve known or explicitly configured public hosts when local DNS returns exclusively fake IPs.
 * Literal addresses, mixed/private results and all other names keep the normal validation path. */
export function needsPolicyDns(host: string, targets: { address: string }[], configured = process.env.TOSCAN_PUBLIC_DNS_HOSTS ?? '') {
  const permitted = publicPolicyHosts.has(host) || configured.toLowerCase().split(',').some(name => name.trim() === host);
  return !isIP(host) && permitted && targets.length > 0 &&
    targets.every(({ address }) => isIP(address) === 4 && /^198\.(18|19)\./.test(address));
}

/** Connect to the address we actually validated. Keep the URL hostname for Host and TLS. */
export async function readPublicResource(address: string, signal: AbortSignal, maxBytes: number, origin?: string, documentRequest = false, httpsOnly = false,
  publicDns = new Map<string, PublicTargets>()): Promise<WebResource> {
  try {
    return await readResource(address, signal, maxBytes, 5, origin, documentRequest, false, httpsOnly, publicDns);
  } catch (error) {
    // A public GET may lose its connection. Revalidate every hop on retry,
    // charging both attempts to the caller's original deadline.
    if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET' || signal.aborted) throw error;
    return readResource(address, signal, maxBytes, 5, origin, documentRequest, true, httpsOnly, publicDns);
  }
}

type PublicTargets = { address: string; family: number }[];

// A proxy may serve synthetic addresses for every hostname and reset IP-only
// TLS. This transport is restricted to the fixed resolver, never a page URL.
// Certificate checks remain enabled. Do not forward URL paths or follow redirects.
async function policyDns(host: string, signal: AbortSignal) {
  const providers = await lookup('dns.google', { all: true }).catch(() => []);
  if (!needsPolicyDns('dns.google', providers, 'dns.google')) {
    return readResource('https://8.8.8.8/resolve?type=A&name=' + encodeURIComponent(host),
      signal, 16384, 0, 'https://8.8.8.8', false);
  }
  const endpoint = new URL('https://dns.google/resolve?type=A');
  endpoint.searchParams.set('name', host);
  return readResource(endpoint.href, signal, 16384, 0, endpoint.origin, false, false, true,
    new Map(), providers[0]);
}

export function policyAnswers(body: Buffer, host: string) {
  const reply = JSON.parse(body.toString('utf8'));
  if (reply?.Status !== 0 || reply.TC || !Array.isArray(reply.Answer) ||
      !Array.isArray(reply.Question) || reply.Question.length !== 1 || reply.Question[0]?.type !== 1 ||
      typeof reply.Question[0]?.name !== 'string' ||
      reply.Question[0]?.name?.toLowerCase().replace(/\.$/, '') !== host.toLowerCase().replace(/\.$/, ''))
    throw new ReadError('FETCH_FAILED');
  const targets: PublicTargets = reply.Answer.filter((rr: { type: number }) => rr?.type === 1)
    .map((rr: { data: string }) => ({ address: rr.data, family: 4 }));
  if (!targets.length || targets.some(t => typeof t.address !== 'string' || isIP(t.address) !== 4 || !publicAddress(t.address)))
    throw new ReadError('BLOCKED_URL');
  return targets;
}

export async function resolvePublicTargets(url: URL, signal: AbortSignal, publicDns = new Map<string, PublicTargets>()) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let targets = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (needsPolicyDns(host, targets)) {
    const previous = publicDns.get(host);
    if (previous) targets = previous;
    else {
      const dns = await policyDns(host, signal);
      targets = policyAnswers(dns.body, host);
      publicDns.set(host, targets);
    }
  }
  if (!targets.length || !targets.every(target => publicAddress(target.address))) throw new ReadError('BLOCKED_URL');
  return targets;
}

async function readResource(address: string, signal: AbortSignal, maxBytes: number, maxRedirects: number, origin: string | undefined, documentRequest: boolean, retried = false, httpsOnly = false,
  publicDns = new Map<string, PublicTargets>(), resolver?: PublicTargets[number]): Promise<WebResource> {
  let url = parseWebUrl(address);
  let httpsChain = url?.protocol === 'https:';
  for (let hop = 0; hop <= maxRedirects; hop++) {
    signal.throwIfAborted();
    if (!url || (httpsOnly && url.protocol !== 'https:') || (origin && url.origin !== origin)) throw new ReadError('BLOCKED_URL');
    if (resolver && (url.origin !== 'https://dns.google' || url.pathname !== '/resolve' || maxRedirects !== 0))
      throw new ReadError('BLOCKED_URL');
    const targets = resolver ? [resolver] : await resolvePublicTargets(url, signal, publicDns);
    signal.throwIfAborted();
    const target = (retried && targets.length > 1) ? targets[1] : targets[0];
    const transport = url.protocol === 'https:' ? https : http;
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const options: http.RequestOptions & { autoSelectFamily: boolean } = {
        agent: false, signal, family: target.family, autoSelectFamily: false,
        lookup: (_name, _options, callback) => callback(null, target.address, target.family),
        headers: {
          ...(documentRequest && { accept: 'text/html, application/xhtml+xml, application/pdf, text/plain;q=0.9, */*;q=0.1' }),
          'accept-encoding': 'gzip, identity',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'user-agent': 'ToScan/0.1',
        },
      };
      const req = transport.get(url!, options, resolve);
      req.on('error', (error: NodeJS.ErrnoException) => {
        // DNS and address validation have finished for this connection. A
        // transport timeout or repeated reset can use the user's authorized
        // browser. A different destination still needs separate permission.
        const timedOut = error.code === 'ABORT_ERR' && signal.reason?.name === 'TimeoutError';
        const legacyHandshake = documentRequest && url?.href === address && error.code === 'EPROTO' &&
          error.message.includes('unsafe legacy renegotiation disabled');
        if ((timedOut || legacyHandshake || (retried && error.code === 'ECONNRESET')) &&
            httpsChain && url && !origin) {
          reject(new ReadError('FETCH_FAILED', address, url.origin === new URL(address).origin ? undefined : url.href));
        } else reject(error);
      });
    });
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        const next = new URL(response.headers.location, url);
        if (!response.headers.location.includes('#')) next.hash = url.hash;
        url = parseWebUrl(next.href);
        httpsChain = httpsChain && url?.protocol === 'https:';
        continue;
      }
      if (status === 404 || status === 410) throw new ReadError('DOCUMENT_NOT_FOUND');
      if (status === 401 || (status === 403 && response.headers['www-authenticate'])) throw new ReadError('LOGIN_REQUIRED');
      if (status === 403) throw new ReadError('ACCESS_DENIED', url.origin === new URL(address).origin ? address : undefined);
      // The server cannot serve a representation for this request. A browser
      // may negotiate the same public document using its native formats.
      if (status === 406 && httpsChain && !origin && url.href === address && !response.headers['www-authenticate'])
        throw new ReadError('FETCH_FAILED', address);
      // A public HTTPS redirect can end at a visitor gateway. Only the exact
      // submitted document is eligible for capture, never the gateway page.
      if (status === 432 && hop > 0 && address.startsWith('https://') && url.protocol === 'https:' &&
          url.origin !== new URL(address).origin && !response.headers['www-authenticate']) {
        throw new ReadError('FETCH_FAILED', address, address);
      }
      const encoding = response.headers['content-encoding']?.trim().toLowerCase() || 'identity';
      if (status < 200 || status >= 300 || Number(response.headers['content-length']) > maxBytes ||
          !['identity', 'gzip'].includes(encoding)) {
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
      let body: Buffer = Buffer.concat(chunks);
      if (encoding === 'gzip') {
        try { body = await unzip(body, { maxOutputLength: maxBytes }); }
        catch { throw new ReadError('FETCH_FAILED'); }
        signal.throwIfAborted();
      }
      return { url: url.href, contentType: response.headers['content-type'] ?? '', body, renderHeaders };
    } finally {
      response.destroy();
    }
  }
  throw new ReadError('FETCH_FAILED');
}
