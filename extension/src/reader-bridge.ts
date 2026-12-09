declare const __TOSCAN_WEB_ORIGIN__: string;
if (location.origin === __TOSCAN_WEB_ORIGIN__ && window === top) {
  void chrome.runtime.sendMessage({ type: 'available' }).then(available => {
    if (available !== true) return;
    document.documentElement.dataset.toscanBrowserReader = 'available';
    document.documentElement.dataset.toscanBrowserRead = '[]';
    let submitted = new Set<string>();
    let turn = '';
    const inFlight = new Set<string>();
    const linkedParents = new Map<string, string>();
    const capturedLinks = new Set<string>();
    const attempts = new Map<string, number>();
    let registered: Promise<boolean> = Promise.resolve(false);
    let remaining = 0;
    let expires = 0;
    const permissions = new Map<string, { url: string; id: string; turn: string; close: () => void }>();
    function releasePermissions() { for (const p of permissions.values()) p.close(); permissions.clear(); }
    window.addEventListener('pagehide', releasePermissions);
    // A trusted click must reach the extension directly; postMessage followed
    // by an asynchronous permission lookup would lose Chrome's user gesture.
    document.addEventListener('click', event => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>('button[data-toscan-permission]');
      const token = button?.dataset.toscanPermission;
      if (!token || button?.disabled || !permissions.has(token)) return;
      void chrome.runtime.sendMessage({ type: 'permission-grant', id: token }).then(granted => {
        window.postMessage({ type: 'toscan-permission-result', id: token, granted: granted === true }, location.origin);
      }, () => window.postMessage({ type: 'toscan-permission-result', id: token, granted: false }, location.origin));
    }, true);
    document.addEventListener('submit', event => {
      if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
      releasePermissions();
      attempts.clear();
      inFlight.clear();
      linkedParents.clear();
      capturedLinks.clear();
      submitted = new Set([...event.target.querySelectorAll<HTMLInputElement>('input')].flatMap(el => {
        const url = URL.parse(el.value);
        return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048 ? [url.href] : [];
      }).slice(0, 3));
      turn = crypto.randomUUID();
      document.documentElement.dataset.toscanBrowserRead = JSON.stringify([...submitted]);
      registered = chrome.runtime.sendMessage({ type: 'begin-read-turn', turn, urls: [...submitted] }).catch(() => false);
      remaining = 2;
      expires = Date.now() + 240_000;
    }, true);

    function deliver(id: string, url: string, requestTurn: string, result: any) {
      if (requestTurn !== turn) {
        if (result?.kind === 'permission-required') void chrome.runtime.sendMessage({ type: 'permission-cancel', id: result.id });
        window.postMessage({ type: 'toscan-read-result', id, document: null }, location.origin);
        return;
      }
      if (result?.kind !== 'permission-required') {
        inFlight.delete(url);
        if (result?.text || result?.pdfUrl) attempts.set(url, 2);
        if (submitted.has(url) && result?.text && URL.parse(result.finalUrl)?.origin === URL.parse(url)?.origin) {
          for (const link of result.links ?? []) {
            const destination = typeof link.url === 'string' && URL.parse(link.url);
            if (destination && destination.protocol === 'https:' && destination.origin === new URL(url).origin)
              linkedParents.set(destination.href, url);
          }
        }
        window.postMessage({ type: 'toscan-read-result', id, document: result }, location.origin);
        return;
      }
      // Permission denial/expiry must not make the URL retryable and re-prompt.
      attempts.set(url, 2);
      const request = result;
      const port = chrome.runtime.connect({ name: 'read-permission:' + request.id });
      let closed = false;
      let ready = false;
      const heartbeat = setInterval(() => { try { port.postMessage({ waiting: true }); } catch { close(); } }, 15_000);
      const timer = setTimeout(close, Math.max(0, request.expires - Date.now()));
      const handshake = setTimeout(() => {
        close();
        if (!ready) window.postMessage({ type: 'toscan-read-result', id, document: null }, location.origin);
      }, 5000);
      function close() {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(timer);
        clearTimeout(handshake);
        port.disconnect();
        permissions.delete(request.id);
      }
      permissions.set(request.id, { url, id, turn: requestTurn, close });
      port.onDisconnect.addListener(() => {
        close();
        window.postMessage(ready ? { type: 'toscan-permission-result', id: request.id, granted: false } :
          { type: 'toscan-read-result', id, document: null }, location.origin);
      });
      port.onMessage.addListener(message => {
        if (message?.ready && !closed && !ready) {
          ready = true;
          clearTimeout(handshake);
          window.postMessage({ type: 'toscan-read-result', id, document: request }, location.origin);
        }
      });
    }
    window.addEventListener('message', async event => {
      if (event.source !== window || event.origin !== location.origin) return;
      if (event.data?.type === 'toscan-permission-cancel') {
        permissions.get(event.data.token)?.close();
        return;
      }
      if (event.data?.type === 'toscan-permission-resume') {
        const pending = permissions.get(event.data.token);
        if (!pending || pending.id !== event.data.id || pending.turn !== turn) return;
        permissions.delete(event.data.token);
        try {
          const result = await chrome.runtime.sendMessage({ type: 'permission-resume', id: event.data.token }).catch(() => null);
          deliver(pending.id, pending.url, pending.turn, result);
        } finally { pending.close(); }
        return;
      }
      if (event.data?.type !== 'toscan-read') return;
      const { url, id, target, related, proof } = event.data;
      if (typeof id !== 'string' || typeof url !== 'string') return;
      const requestTurn = turn;
      let result = null;
      const selected = Date.now() < expires && submitted.has(url) && !inFlight.has(url) && (attempts.get(url) ?? 0) < 2;
      const parent = proof?.parent;
      const destination = URL.parse(url);
      let linked = Date.now() < expires && related === true && remaining > 0 && !submitted.has(url) &&
        !capturedLinks.has(url) && target === url && typeof parent === 'string' && submitted.has(parent) &&
        destination?.protocol === 'https:' && !destination.port && !destination.username && !destination.password &&
        destination.origin === new URL(parent).origin;
      if (!selected && !linked) {
        // Do not release the lock of another request for this URL.
        window.postMessage({ type: 'toscan-read-result', id, document: null }, location.origin);
        return;
      }
      if (selected) {
        inFlight.add(url);
        attempts.set(url, (attempts.get(url) ?? 0) + 1);
        if (target && URL.parse(target)?.origin !== new URL(url).origin) attempts.set(url, 2);
      }
      if (linked) {
        remaining--;
        capturedLinks.add(url);
        if (linkedParents.get(url) !== parent) {
          const confirmed = typeof proof?.token === 'string' &&
            await fetch('/api/attachment-check', { method: 'POST', credentials: 'same-origin', redirect: 'error',
              signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: proof.token, parent, url }) }).catch(() => null);
          linked = !!confirmed && confirmed.status === 204 && requestTurn === turn && Date.now() < expires;
        }
      }
      if ((selected || linked) && await registered && requestTurn === turn) {
        result = await chrome.runtime.sendMessage({ type: selected ? 'capture' : 'capture-linked', turn: requestTurn, url, target, parent }).catch(() => null);
      }
      deliver(id, url, requestTurn, result);
    });
  }).catch(() => {});
}
export {};
