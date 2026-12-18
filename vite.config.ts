// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, cloudflare (build-only),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... } }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

const PRODUCTION_API_TARGET = "https://unkind-till-scanning.ngrok-free.dev";

export default defineConfig({
  cloudflare: false,
  vite: {
    build: {
      sourcemap: true,
    },
    server: {
      proxy: {
        "/api": {
          target: PRODUCTION_API_TARGET,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    preview: {
      allowedHosts: true,
    },
  },
  tanstackStart: {
    client: {
      entry: "main",
    },
    spa: {
      enabled: true,
      prerender: {
        outputPath: "/index",
      },
    },
  },
});
