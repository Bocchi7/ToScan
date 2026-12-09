import assert from 'node:assert/strict';
import test from 'node:test';
import { preparePermission, grantPermission, takePermission, cancelPermission } from '../../extension/src/permission-requests.ts';

test('redirect grants are synchronous, bound to the requesting document, expiring and single-use', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const calls: chrome.permissions.Permissions[] = [];
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { permissions: {
    request: (permissions: chrome.permissions.Permissions) => { calls.push(permissions); return Promise.resolve(true); },
  } } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'chrome', descriptor);
    else Reflect.deleteProperty(globalThis, 'chrome');
  });
  const sender: chrome.runtime.MessageSender = { id: 'extension', url: 'https://workbench.example/', documentId: 'document-a', frameId: 0 };
  const request = preparePermission('https://source.example/terms', 'https://target.example/policy', sender);
  t.after(() => cancelPermission(request.id, sender));
  assert.equal(await grantPermission(request.id, { ...sender, documentId: 'another-document' }), false);
  assert.equal(calls.length, 0);
  const granted = grantPermission(request.id, sender);
  assert.deepEqual(calls, [{ origins: ['https://target.example/*'] }]); // no await before request
  assert.equal(await granted, true);
  assert.equal(takePermission(request.id, { ...sender, frameId: 1 }), undefined);
  assert.equal(takePermission(request.id, sender)?.request.target, request.target);
  assert.equal(takePermission(request.id, sender), undefined);

  const expired = preparePermission(request.url, request.target, sender);
  expired.expires = Date.now() - 1;
  assert.equal(await grantPermission(expired.id, sender), false);
  // Restore its deadline only to release the test's timer.
  expired.expires = Date.now() + 1000;
  cancelPermission(expired.id, sender);
  const cancelled = preparePermission(request.url, request.target, sender);
  cancelPermission(cancelled.id, sender);
  assert.equal(await grantPermission(cancelled.id, sender), false);
});
