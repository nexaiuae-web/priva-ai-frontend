/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_RECAPTCHA_SITE_KEY?: string;
  readonly VITE_ENABLE_SENTRY?: string;
  readonly VITE_ENABLE_TAWK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
