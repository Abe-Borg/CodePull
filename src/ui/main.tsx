import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { reportProblem, ScreenGuard } from './components';
import './styles.css';

// Errors nothing caught, in an event handler or a promise nobody awaited, go to the activity log.
window.addEventListener('error', (event) => reportProblem('window', event.error ?? event.message));
window.addEventListener('unhandledrejection', (event) => reportProblem('promise', event.reason));

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ScreenGuard name="App">
      <App />
    </ScreenGuard>
  </React.StrictMode>,
);
