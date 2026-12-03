import { parseWebUrl } from '../../src/link-import.ts';

const trackingKeys = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'dclid', 'fbclid', 'msclkid', '_ga', '_gl',
  'spm', 'spm_id_from', 'pvareaid', 'icid',
]);
const credentialKey = /^(?:x-(?:amz|goog|oss)-.*|signature|sig|sign|hmac|hash|token|(?:access|auth|security)[_-]?token|session(?:[_-]?id)?|sid|auth|authkey|key-pair-id|expires?|policy|code|nonce)$/iu;
const cacheBuster = /^(?:_\d{13}|_=\d{13}|cache_ttl=\d+)$/u;

export function cleanDetectedUrl(address: string): string {
  const url = parseWebUrl(address);
  if (!url?.search) return address;

  const parameters = url.search.slice(1).split('&').map((raw) => ({
    raw,
    key: new URLSearchParams(raw).keys().next().value?.toLowerCase() ?? '',
  }));

  // Changing even a tracking parameter can invalidate a signed URL.
  if (parameters.some(({ key }) => credentialKey.test(key))) return address;
  const kept = parameters.filter(({ key, raw }) => !trackingKeys.has(key) && !cacheBuster.test(raw));
  if (kept.length === parameters.length) return address;

  // Preserve the encoding, order and repeated values of the remaining parameters.
  url.search = kept.map(({ raw }) => raw).join('&');
  return url.href;
}
