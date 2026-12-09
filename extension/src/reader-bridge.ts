declare const __TOSCAN_WEB_ORIGIN__: string;
if (location.origin === __TOSCAN_WEB_ORIGIN__ && window === top) {
  void chrome.runtime.sendMessage({ type: 'available' }).then(available => {
    if (available !== true) return;
    document.documentElement.dataset.toscanBrowserReader = 'available';
    document.documentElement.dataset.toscanBrowserRead = '[]';
    let submitted = new Set<string>();
    let turn = '';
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
        if (result?.text || result?.pdfUrl) attempts.set(url, 2);
        window.postMessage({ type: 'toscan-read-result', id, document: result }, location.origin);
        return;
      }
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
      const { url, id, target, related } = event.data;
      if (typeof id !== 'string' || typeof url !== 'string') return;
      const requestTurn = turn;
      let result = null;
      const selected = Date.now() < expires && submitted.has(url) && (attempts.get(url) ?? 0) < 2;
      const linked = Date.now() < expires && related === true && remaining > 0 && !submitted.has(url);
      if (selected) attempts.set(url, (attempts.get(url) ?? 0) + 1);
      if (linked) remaining--;
      if ((selected || linked) && await registered && requestTurn === turn) {
        result = await chrome.runtime.sendMessage({ type: selected ? 'capture' : 'capture-linked', turn: requestTurn, url, target }).catch(() => null);
      }
      deliver(id, url, requestTurn, result);
    });
  }).catch(() => {});
}
export {};
