import { LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { reasoningEfforts, supportsDeepSeekThinking } from '../../src/contracts.ts';
import type { ModelSettings, UpdateModelSettings } from '../../src/contracts.ts';

const effortLabels = ['极低', '低', '中', '高', '很高', '最高'];

interface SettingsApi {
  getSettings(): Promise<ModelSettings>;
  updateSettings(input: UpdateModelSettings): Promise<ModelSettings>;
}

export function SettingsPanel({ api, onClose }: { api: SettingsApi; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<ModelSettings>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    let active = true;
    void api.getSettings().then(value => {
      if (active) setSettings(value);
    }).catch(() => {
      if (active) setError('无法读取设置，请检查本机工作台服务。');
    });
    return () => { active = false; };
  }, [api.getSettings]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !settings) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const apiKey = String(data.get('apiKey') ?? '').trim();
    const input: UpdateModelSettings = {
      baseUrl: String(data.get('baseUrl')),
      model: String(data.get('model')),
      ...(supportsDeepSeekThinking(String(data.get('model')).trim()) && {
        thinking: data.has('thinking') ? 'enabled' : 'disabled',
        reasoningEffort: (data.get('reasoningEffort') ?? settings.reasoningEffort) as ModelSettings['reasoningEffort'],
      }),
      modelTimeoutMs: Math.round(Number(data.get('modelTimeoutSeconds')) * 1000),
      analysisTimeoutMs: Math.round(Number(data.get('analysisTimeoutSeconds')) * 1000),
      maxLookupRounds: Number(data.get('maxLookupRounds')),
      ...(apiKey ? { apiKey } : {}),
    };
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      setSettings(await api.updateSettings(input));
      (form.elements.namedItem('apiKey') as HTMLInputElement).value = '';
      setSaved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  }

  const [model, setModel] = useState<string>();
  const [thinking, setThinking] = useState<boolean>();
  const showThinking = settings && supportsDeepSeekThinking((model ?? settings.model).trim());
  return <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title" onCancel={event => {
    event.preventDefault();
    if (!saving) onClose();
  }}>
    <header className="settings-header">
      <h2 id="settings-title">设置</h2>
      <button type="button" className="icon-button" aria-label="关闭设置" disabled={saving} onClick={onClose}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>
    {!settings && (error
      ? <p className="settings-load" role="alert">{error}</p>
      : <p className="settings-load" role="status">正在读取配置…</p>)}
    {settings && <form className="settings-form" onSubmit={save} onChange={() => setSaved(false)}>
      <fieldset disabled={saving}>
        <legend>模型连接</legend>
        <p className="settings-format">API 格式 <strong>OpenAI Chat Completions</strong></p>
        <label>API 地址
          <input name="baseUrl" type="url" required maxLength={2048} defaultValue={settings.baseUrl}
            aria-describedby="api-address-help" />
        </label>
        <small id="api-address-help">填写 API 根地址，例如 https://api.deepseek.com。</small>
        <label>API 密钥
          <input name="apiKey" type="password" autoComplete="new-password" maxLength={4096}
            placeholder={settings.apiKeyConfigured ? '已配置，留空保留' : '输入 API 密钥'} />
        </label>
        <label>模型名称
          <input name="model" required maxLength={256} value={model ?? settings.model} onChange={event => setModel(event.target.value)} />
        </label>
        {showThinking && <>
          <label className="settings-check">
            <input name="thinking" type="checkbox" checked={thinking ?? settings.thinking === 'enabled'}
              onChange={event => setThinking(event.target.checked)} />
            启用思考模式
          </label>
          {(thinking ?? settings.thinking === 'enabled') && <label>思考强度
            <select name="reasoningEffort" defaultValue={settings.reasoningEffort}>
              {reasoningEfforts.map((value, index) => <option key={value} value={value}>{effortLabels[index]}</option>)}
            </select>
          </label>}
        </>}
      </fieldset>
      <details className="settings-advanced">
        <summary>高级设置</summary>
        <fieldset disabled={saving}>
          <label>单次模型请求超时（秒）
            <input name="modelTimeoutSeconds" type="number" min="0.001" max="2147483.647" step="0.001"
              required defaultValue={settings.modelTimeoutMs / 1000} />
          </label>
          <label>整轮分析超时（秒）
            <input name="analysisTimeoutSeconds" type="number" min="0.001" max="2147483.647" step="0.001"
              required defaultValue={settings.analysisTimeoutMs / 1000} />
          </label>
          <label>自动补查轮数
            <input name="maxLookupRounds" type="number" min="0" step="1" required defaultValue={settings.maxLookupRounds}
              aria-describedby="lookup-help" />
          </label>
          <small id="lookup-help">设为 0 可关闭自动读取关联协议。</small>
        </fieldset>
      </details>
      {error && <p className="error-banner" role="alert">{error}</p>}
      {saved && <p className="settings-success" role="status">配置已保存，下次提交分析时生效。</p>}
      <footer className="settings-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={onClose}>关闭</button>
        <button type="submit" className="button primary" disabled={saving}>
          {saving && <LoaderCircle className="spin" size={17} aria-hidden="true" />}
          {saving ? '保存中…' : '保存设置'}
        </button>
      </footer>
    </form>}
  </dialog>;
}
