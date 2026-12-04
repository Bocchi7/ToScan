declare const __TOSCAN_WEB_ORIGIN__: string;
if (location.origin === __TOSCAN_WEB_ORIGIN__ && window === top) {
  void chrome.runtime.sendMessage({ type: 'available' }).then((urls: string[]) => {
    if (!Array.isArray(urls) || !urls.length) return;
    document.documentElement.dataset.toscanBrowserRead = JSON.stringify(urls);
    let submitted = new Set<string>();
    let expires = 0;
    document.addEventListener('submit', event => {
      if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
      submitted = new Set([...event.target.querySelectorAll<HTMLInputElement>('input')].map(el => {
        try { return new URL(el.value).href; } catch { return ''; }
      }).filter(url => urls.includes(url)));
      expires = Date.now() + 100_000;
    }, true);
    window.addEventListener('message', async event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'toscan-read') return;
      const { url, id } = event.data;
      if (typeof id !== 'string') return;
      let document = null;
      if (Date.now() < expires && submitted.delete(url))
        document = await chrome.runtime.sendMessage({ type: 'capture', url, target: event.data.target }).catch(() => null);
      window.postMessage({ type: 'toscan-read-result', id, document }, location.origin);
    });
  }).catch(() => {});
}
export {};
