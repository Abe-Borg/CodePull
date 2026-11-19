import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ScreenGuard } from './components';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ScreenGuard>
      <App />
    </ScreenGuard>
  </React.StrictMode>,
);
