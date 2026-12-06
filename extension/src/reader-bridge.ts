declare const __TOSCAN_WEB_ORIGIN__: string;
if (location.origin === __TOSCAN_WEB_ORIGIN__ && window === top) {
  void chrome.runtime.sendMessage({ type: 'available' }).then((urls: string[]) => {
    if (!Array.isArray(urls)) return;
    document.documentElement.dataset.toscanBrowserRead = JSON.stringify(urls);
    if (!urls.length) return;
    let submitted = new Set<string>();
    let selected = new Set<string>();
    let retryable = new Set<string>();
    const linked = new Map<string, string>();
    const capturedLinks = new Set<string>();
    let remaining = 0;
    let expires = 0;
    document.addEventListener('submit', event => {
      if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
      submitted = new Set([...event.target.querySelectorAll<HTMLInputElement>('input')].map(el => {
        try { return new URL(el.value).href; } catch { return ''; }
      }).filter(url => urls.includes(url)));
      retryable = new Set(submitted);
      selected = new Set(submitted);
      linked.clear();
      capturedLinks.clear();
      remaining = 2;
      expires = Date.now() + 100_000;
    }, true);
    window.addEventListener('message', async event => {
      if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'toscan-read') return;
      const { url, id } = event.data;
      if (typeof id !== 'string') return;
      let document = null;
      if (Date.now() < expires && submitted.delete(url)) {
        const turn = submitted;
        document = await chrome.runtime.sendMessage({ type: 'capture', url, target: event.data.target }).catch(() => null);
        if (turn !== submitted) document = null;
        else if (!document && retryable.delete(url) &&
            (!event.data.target || URL.parse(event.data.target)?.origin === new URL(url).origin)) {
          submitted.add(url);
          expires = Date.now() + 100_000;
        }
        if (turn === submitted && document?.text && new URL(document.finalUrl).origin === new URL(url).origin) {
          for (const link of document.links ?? []) if (new URL(link.url).origin === new URL(url).origin) linked.set(link.url, url);
          expires = Date.now() + 120_000;
        }
      } else if (Date.now() < expires && remaining > 0 && event.data.target === url && linked.has(url) && !capturedLinks.has(url)) {
        const parent = linked.get(url);
        linked.delete(url);
        capturedLinks.add(url);
        remaining--;
        document = await chrome.runtime.sendMessage({ type: 'capture-linked', url, parent }).catch(() => null);
      } else if (Date.now() < expires && remaining > 0 && event.data.target === url && event.data.proof && !capturedLinks.has(url)) {
        const {parent, token} = event.data.proof;
        const dest = typeof url === 'string' && URL.parse(url);
        if (selected.has(parent) && !selected.has(url) && dest && dest.protocol === 'https:' && !dest.port &&
            !dest.username && !dest.password && dest.origin === new URL(parent).origin && typeof token === 'string') {
          const turn = selected;
          remaining--;
          capturedLinks.add(url);
          const confirmed = await fetch('/api/attachment-check', {method: 'POST', credentials: 'same-origin',
            headers: {'Content-Type':'application/json'}, body: JSON.stringify({parent, token, url})}).catch(() => null);
          if (confirmed?.status === 204 && turn === selected && Date.now() < expires)
            document = await chrome.runtime.sendMessage({type: 'capture-linked', url, parent}).catch(() => null);
          if (turn !== selected) document = null;
        }
      }
      window.postMessage({ type: 'toscan-read-result', id, document }, location.origin);
    });
  }).catch(() => {});
}
export {};
