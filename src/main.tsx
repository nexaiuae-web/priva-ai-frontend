import * as Sentry from "@sentry/react";
import { StrictMode, startTransition } from "react";
import { hydrateRoot } from "react-dom/client";
import { StartClient } from "@tanstack/react-start/client";

import "./i18n";

const sentryEnabled = import.meta.env.VITE_ENABLE_SENTRY === "true";
const sentryDsn = import.meta.env.VITE_SENTRY_DSN?.trim();

if (sentryEnabled && sentryDsn) {
  try {
    Sentry.init({
    dsn: sentryDsn,
    integrations: [Sentry.browserTracingIntegration(), Sentry.replayIntegration()],
    tracesSampleRate: 1.0,
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1.0,
    });
  } catch {
    // Keep Sentry failures from spamming the console when blocked.
  }
}

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartClient />
    </StrictMode>,
  );
});
