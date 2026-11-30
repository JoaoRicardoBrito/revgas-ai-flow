import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource/rubik/latin-400.css';
import '@fontsource/rubik/latin-500.css';
import '@fontsource/rubik/latin-600.css';
import '@fontsource/rubik/latin-700.css';
import '@fontsource/rubik/latin-800.css';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Falta o elemento #root');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
