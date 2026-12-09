export function permissionChannel(id: string): Promise<(() => void) | null> {
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: 'read-permission:' + id });
    let ready = false;
    let closed = false;
    const heartbeat = setInterval(() => { try { port.postMessage({ waiting: true }); } catch { close(); } }, 15_000);
    const timeout = setTimeout(close, 60_000);
    const handshake = setTimeout(close, 5000);
    function close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(timeout);
      clearTimeout(handshake);
      port.disconnect();
      if (!ready) { ready = true; resolve(null); }
    }
    port.onDisconnect.addListener(close);
    port.onMessage.addListener(message => {
      if (!ready && message?.ready) { ready = true; clearTimeout(handshake); resolve(close); }
    });
  });
}
