const placeholders = {
  url: '【链接】',
  phone: '【手机号】',
  idCard: '【身份证号】',
  email: '【邮箱】',
  credential: '【凭证】',
};

// Treat recognizable credentials as one unit, before looking for phone
// numbers in them. Do not classify arbitrary long numbers or prose as keys.
const credential = /(?<![a-z0-9_])(?:(?:bearer|authorization\s*:\s*basic)\s+[a-z0-9._~+\/=-]{6,}|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_.-]{12,}|eyJ[a-z0-9_-]{6,}\.[a-z0-9_-]{4,}\.[a-z0-9_-]{4,})(?![a-z0-9_])/giu;
const assigned = /(?<![a-z0-9_])((?:api[ _-]?key|(?:access|auth|refresh|id)?[_-]?token|session[_-]?id|password|secret|密码|密钥|验证码)["']?[ \t]*[:=][ \t]*)(?:"[^"\r\n]+"|'[^'\r\n]+'|(?:bearer[ \t]+)?[!-~]{4,})/giu;
const email = /(?<![a-z0-9._%+-])[a-z0-9._%+-][a-z0-9._%+'-]{0,63}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}(?![a-z0-9_-])/giu;
// Check date shape, not the official checksum. A mistyped final digit
// should not expose the rest of an identity number.
const idCard = /(?<![a-z0-9])[1-8]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dx](?![a-z0-9])/giu;
const phone = /(?<![a-z0-9])(?:(?:\+|00)?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?![a-z0-9])/giu;

const sensitivePath = /(?:^|[\/;?&#])(?:api[_-]?key|(?:access|auth|refresh|id)?[_-]?token|session(?:[_-]?id)?|secret|password|signature|ticket|sid|code|auth)[/=][^/]+/iu;
const cleanPath = '/_redacted_';

// Examine encoded path fields too. Do not re-encode normal paths, including
// localized document slugs. A malformed escape should not expose its suffix.
function hasSensitivePath(path: string) {
  if (path === '/' || path === cleanPath) return false;
  for (let pass = 0; pass < 2 && path.includes('%'); pass++) {
    try { path = decodeURIComponent(path); }
    catch { return true; }
  }
  return sensitivePath.test(path) || minimize(path, 'path').text !== path;
}

// For display to the model only. The reader, cache and source verification
// must keep the exact URL, including signed parameters and SPA routes.
export function modelUrl(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return '';
  return parsed.origin + (hasSensitivePath(parsed.pathname) ? cleanPath : parsed.pathname);
}

function minimize(text: string, mode: 'question' | 'content' | 'path') {
  const counts: Record<string, number> = {};
  // Normalize widths once unless a replacement changes the offsets.
  let folded: string | undefined;
  function mask(kind: keyof typeof placeholders, pattern: RegExp) {
    // Same UTF-16 indices on both strings. Preserve punctuation, character
    // widths and spacing in portions that did not match any sensitive field.
    const comparable = kind === 'url' ? text :
      (folded ??= text.replace(/[Ａ-Ｚａ-ｚ０-９＠．＋－：＝]/gu, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
    let output = '';
    let offset = 0;
    for (const match of comparable.matchAll(pattern)) {
      let replacement: string = placeholders[kind];
      if (kind === 'url') {
        const address = URL.parse(match[0]);
        if (address) {
          const hidePath = hasSensitivePath(address.pathname);
          if (!hidePath && !address.username && !address.password && !/[?#]/u.test(match[0])) continue;
          replacement = address.origin + (hidePath ? cleanPath : address.pathname);
        }
      }
      // Do not turn headings such as "Password: must contain eight ..." into
      // credentials. Quoted values and explicit assignments remain sensitive.
      if (mode === 'content' && pattern === assigned && /:\s*$/u.test(match[1]) &&
          /^(?:must|should|will|please|never|users?|required|your|used|only|with|this|that)$/iu.test(match[0].slice(match[1].length))) continue;
      output += text.slice(offset, match.index + (match[1]?.length ?? 0));
      output += replacement;
      counts[kind] = (counts[kind] ?? 0) + 1;
      offset = match.index + match[0].length;
    }
    if (offset) {
      text = output + text.slice(offset);
      folded = undefined;
    }
  }
  if (mode !== 'path') mask('url', /https?:\/\/[^\s<>"'，。；、【】（）《》“”‘’]+/giu);
  mask('credential', assigned);
  mask('credential', credential);
  mask('email', email);
  mask('idCard', idCard);
  mask('phone', phone);
  return { text, counts };
}

/** Counts never contain original values or offsets. Pattern detection
 * deliberately does not attempt to anonymize arbitrary free text. */
export function redactQuestion(text: string) {
  return minimize(text, 'question');
}

/** For the model's copy of prose only. Never mutate the source snapshot. */
export function redactContent(text: string) {
  return minimize(text, 'content');
}

// Titles and anchor labels can themselves be pasted URLs or contact details.
export function redactMetadata(text: string): string {
  return redactQuestion(text).text;
}
