import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider } from './auth/AuthProvider';
import { AuthCallbackPage } from './components/AuthCallbackPage';
import { SnapComposer } from './components/SnapComposer';
import { VoiceOverlay } from './voice/VoiceOverlay';
import { VoiceButtonsOverlay } from './voice-buttons/VoiceButtonsOverlay';
import { ChatWindowApp } from './ChatWindowApp';
import { TooltipProvider } from './components/ui/Tooltip';
import { parseChatPopoutSessionIdFromHash } from '../shared/chat-popout';
import './styles/globals.css';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/github-dark-dimmed.min.css';
import './i18n/config'; // Initialize i18n
import {
  normalizeRendererLogValue,
  RendererDiagnosticsDeduper,
  shouldCaptureConsoleError,
} from './utils/renderer-diagnostics';
function writeRendererDiagnostic(kind: string, args: unknown[]): void {
  const logApi = window.electronAPI?.logs?.write;
  if (!logApi) {
    return;
  }

  const payload = {
    kind,
    href: window.location.href,
    userAgent: navigator.userAgent,
    timestamp: new Date().toISOString(),
    args: args.map((arg) => normalizeRendererLogValue(arg)),
  };

  void logApi('error', '[RendererDiagnostic]', payload).catch(() => {
    // Ignore diagnostics forwarding failures to avoid feedback loops.
  });
}

function installRendererDiagnostics(): void {
  if (typeof window === 'undefined' || !window.electronAPI?.logs?.write) {
    return;
  }

  const diagnosticsWindow = window as Window & { __rendererDiagnosticsInstalled?: boolean };
  if (diagnosticsWindow.__rendererDiagnosticsInstalled) {
    return;
  }
  diagnosticsWindow.__rendererDiagnosticsInstalled = true;
  const deduper = new RendererDiagnosticsDeduper();

  const originalConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    originalConsoleError(...args);
    if (shouldCaptureConsoleError(args) && deduper.shouldReport(args)) {
      writeRendererDiagnostic('console.error', args);
    }
  };

  window.addEventListener('error', (event) => {
    const payload = [
      {
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        error: normalizeRendererLogValue(event.error),
      },
    ];
    if (deduper.shouldReport(payload)) {
      writeRendererDiagnostic('window.error', payload);
    }
  });

  window.addEventListener('unhandledrejection', (event) => {
    const payload = [event.reason];
    if (deduper.shouldReport(payload)) {
      writeRendererDiagnostic('window.unhandledrejection', payload);
    }
  });
}

installRendererDiagnostics();

if (typeof document !== 'undefined' && window.electronAPI?.platform === 'darwin') {
  document.documentElement.classList.add('electron-darwin');
}

function Root() {
  const isAuthCallback =
    typeof window !== 'undefined' &&
    window.location.pathname.replace(/\/$/, '') === '/auth/callback';

  if (isAuthCallback) {
    return <AuthCallbackPage />;
  }

  if (typeof window !== 'undefined' && window.location.hash === '#snap') {
    return <SnapComposer />;
  }

  if (typeof window !== 'undefined' && window.location.hash === '#voice') {
    return <VoiceOverlay />;
  }

  if (typeof window !== 'undefined' && window.location.hash === '#voice-buttons') {
    return <VoiceButtonsOverlay />;
  }

  const chatPopoutSessionId =
    typeof window !== 'undefined' ? parseChatPopoutSessionIdFromHash(window.location.hash) : null;
  if (chatPopoutSessionId) {
    return (
      <AuthProvider>
        <ChatWindowApp sessionId={chatPopoutSessionId} />
      </AuthProvider>
    );
  }

  return (
    <AuthProvider>
      <App />
    </AuthProvider>
  );
}

// Note: StrictMode removed to prevent double-rendering issues with IPC
ReactDOM.createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <TooltipProvider delayDuration={350} skipDelayDuration={0}>
      <Root />
    </TooltipProvider>
  </ErrorBoundary>
);
