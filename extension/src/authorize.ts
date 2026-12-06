import { secureCaptureUrl } from '../../src/link-import.ts';

export async function authorize(urls: string[]) {
  const selected = urls.map(url => ({ url, secure: secureCaptureUrl(url) })).filter(item => item.secure);
  const origins = [...new Set(selected.map(item => item.secure!.origin + '/*'))];
  if (!origins.length) return [];
  if (await chrome.permissions.request({ origins }).catch(() => false)) return selected.map(item => new URL(item.url).href);
  const retained = new Set(await Promise.all(origins.map(async origin =>
    await chrome.permissions.contains({ origins: [origin] }).catch(() => false) ? origin : undefined)));
  return selected.filter(item => retained.has(item.secure!.origin + '/*')).map(item => new URL(item.url).href);
}
