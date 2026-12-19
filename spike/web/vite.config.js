import { defineConfig } from "vite";

// The generated Graft config.js uses top-level await, which needs an ES2022 target.
export default defineConfig({
  server: { port: 5199, strictPort: true, host: "127.0.0.1" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: { target: "es2022" },
  esbuild: { target: "es2022" },
  logLevel: "warn",
});
