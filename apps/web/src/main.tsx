import { AccountRecoveryPage } from './pages/AccountRecoveryPage';
import { EmailConfirmationPage, takeEmailProof } from './pages/EmailConfirmationPage';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppErrorBoundary } from './AppErrorBoundary';
import { installClientDiagnostics } from './client-diagnostics';
import './styles.css';
import './accessibility.css';
import './components/system-tabs.css';
import './pages/PublicEntryHeroV2.css';

const emailConfirmation = window.location.pathname === '/confirm-email';
const recovery = window.location.pathname === '/' && window.location.search === '?recover-account';
const emailProof = emailConfirmation || recovery ? takeEmailProof() : '';
const container = document.getElementById('root');
if (!recovery) installClientDiagnostics();
if (!container) {
  throw new Error('root element missing');
}

// The application renders immediately. The Electronics component catalog is
// nearly a megabyte and belongs to one subject module, so it is loaded with
// that module's chunk rather than gating the first screen for everybody.
createRoot(container).render(
  <React.StrictMode>
    <AppErrorBoundary>
      {recovery ? (
        <AccountRecoveryPage token={emailProof} />
      ) : emailConfirmation ? (
        <EmailConfirmationPage token={emailProof} />
      ) : (
        <App />
      )}
    </AppErrorBoundary>
  </React.StrictMode>,
);
