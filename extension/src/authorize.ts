import { secureCaptureUrl } from '../../src/link-import.ts';

export async function authorize(urls: string[]) {
  const selected = urls.map(url => ({ url, secure: secureCaptureUrl(url) })).filter(item => item.secure);
  const origins = [...new Set(selected.map(item => item.secure!.origin + '/*'))];
  if (!origins.length || !await chrome.permissions.request({ origins }).catch(() => false)) return [];
  return selected.map(item => new URL(item.url).href);
}
