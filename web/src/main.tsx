import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { httpApi, modelSettingsApi } from './api.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');

const app = createRoot(root);
if (import.meta.env.DEV && import.meta.env.MODE === 'mock') {
  void import('./mock.tsx').then(({ MockApp }) => app.render(<StrictMode><MockApp /></StrictMode>));
} else {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const url = new URL(location.href);
  const openSettings = local && url.searchParams.get('settings') === '1';
  if (openSettings) {
    url.searchParams.delete('settings');
    history.replaceState(history.state, '', url);
  }
  app.render(<StrictMode><App api={local ? { ...httpApi, ...modelSettingsApi } : httpApi}
    openSettings={openSettings} feedbackUrl={import.meta.env.VITE_TOSCAN_FEEDBACK_URL} /></StrictMode>);
}
