import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { getReadPermissions, subscribeReadPermissions, cancelReadPermissions, dismissReadPermission, grantReadPermission } from './read-permission.ts';

export function ReadPermissionPrompts() {
  const current = useSyncExternalStore(subscribeReadPermissions, getReadPermissions);
  const prompt = current.find(item => item.status === 'waiting' || item.status === 'requesting');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    window.addEventListener('pagehide', cancelReadPermissions);
    return () => { window.removeEventListener('pagehide', cancelReadPermissions); cancelReadPermissions(); };
  }, []);
  useEffect(() => {
    if (prompt && dialog.current && !dialog.current.open) dialog.current.showModal();
    else if (!prompt) dialog.current?.close();
  }, [prompt?.request.id]);
  return <>
    {createPortal(<dialog className="read-permission-dialog" ref={dialog} aria-labelledby="read-permission-title"
      onCancel={event => { event.preventDefault(); prompt?.finish(false); }}>
      {prompt && <>
        <h2 id="read-permission-title">需要读取网站协议</h2>
        <p>{prompt.request.reason === 'related' ? '分析需要补充读取关联协议，后端未能获取正文。' :
          prompt.request.reason === 'source' ? '后端未能获取协议正文，需要使用扩展读取。' : '协议跳转到了另一个网站，需要使用扩展读取。'}</p>
        <p className="read-permission-site">{new URL(prompt.request.target).host}</p>
        <p className="read-permission-help">点击“申请读取权限”继续；需要新增权限时，Chrome 会弹出确认窗口。</p>
        <div className="read-permission-actions">
          <button type="button" className="button secondary" onClick={() => prompt.finish(false)}>跳过</button>
          <button type="button" className="button primary" data-toscan-permission={prompt.request.id} disabled={prompt.status === 'requesting'}
            onClick={event => { if (event.isTrusted) grantReadPermission(prompt); }}>
            {prompt.status === 'requesting' ? '请在 Chrome 弹窗中确认…' : '申请读取权限'}
          </button>
        </div>
      </>}
    </dialog>, document.body)}
    {current.filter(item => item.status === 'declined' || item.status === 'expired').map(item =>
      <div className="read-permission-notice" key={item.request.id}>
        <p role="status">{item.status === 'expired'
          ? '浏览器补读等待已结束，本次跳过该材料。此提示不代表整轮分析失败。'
          : '未获得浏览器读取权限，本次跳过该材料。此提示不代表整轮分析失败。'}（{new URL(item.request.target).host}）</p>
        <button type="button" className="button secondary" onClick={() => dismissReadPermission(item)}>关闭提示</button>
      </div>)}
  </>;
}
