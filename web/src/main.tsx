import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { httpApi } from './api.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root');

const app = createRoot(root);
if (import.meta.env.DEV && import.meta.env.MODE === 'mock') {
  void import('./mock.tsx').then(({ MockApp }) => app.render(<StrictMode><MockApp /></StrictMode>));
} else {
  app.render(<StrictMode><App api={httpApi} feedbackUrl={import.meta.env.VITE_TOSCAN_FEEDBACK_URL} /></StrictMode>);
}
