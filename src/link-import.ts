export function parseWebUrl(value: string): URL | undefined {
  const address = value.trim();
  if (!/^https?:\/\/[^/\\\s]/iu.test(address)) return undefined;
  try {
    const url = new URL(address);
    if (!url.username && !url.password) return url;
  } catch {
    return undefined;
  }
}

// Browser capture is always HTTPS. Keep the submitted URL as the document key.
export function secureCaptureUrl(value: string): URL | undefined {
  const url = parseWebUrl(value);
  if (!url || (url.protocol === 'http:' && url.port)) return;
  url.protocol = 'https:';
  return url;
}

export function reviewLinks(rows: string[]) {
  const urls: string[] = [];
  const invalid: number[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const value = row.trim();
    if (!value) return;
    const url = parseWebUrl(value);
    if (!url) {
      invalid.push(index);
    } else if (!seen.has(url.href)) {
      seen.add(url.href);
      urls.push(value);
    }
  });
  return { urls, invalid };
}

export function buildImportUrl(origin: string, urls: string[]) {
  const target = new URL('/', origin);
  if (urls.length) {
    const params = new URLSearchParams({ v: '1' });
    urls.forEach((url) => params.append('url', url));
    target.hash = params.toString();
  }
  return target.href;
}

export function readImport(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (!params.has('v') && !params.has('url')) return null;
  const rows = params.getAll('url');
  if (params.getAll('v').length !== 1 || params.get('v') !== '1' || !rows.length) {
    return { urls: [], error: '链接导入格式无效，请手动添加协议链接。' };
  }
  const { urls, invalid } = reviewLinks(rows);
  return { urls, error: invalid.length || !urls.length ? '部分导入链接无效，请核对后手动补充。' : '' };
}
