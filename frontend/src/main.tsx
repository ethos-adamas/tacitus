import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import App from './App.tsx';
import { initProtocol } from './infrastructure/protocol/protocolAdapter';
import './index.css';
import './infrastructure/theme/baseFonts.css';
import { store } from './application/store/store';
import AppErrorBoundary from './ui/AppErrorBoundary';
import { startPerformanceMonitor } from './infrastructure/performance/performanceMonitor';
import {
  applyTheme,
  loadThemeChoice,
  resolveTheme,
} from './infrastructure/theme/theme';

applyTheme(
  resolveTheme(
    loadThemeChoice(),
    typeof matchMedia === 'function' &&
      matchMedia('(prefers-color-scheme: dark)').matches,
  ),
);
startPerformanceMonitor();
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Offline startup must be independent of notification permission.
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}
await initProtocol();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <Provider store={store}>
        <App />
      </Provider>
    </AppErrorBoundary>
  </StrictMode>,
);
