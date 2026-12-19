import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The generated Graft's config.js uses top-level await, which needs an ES2022 target (spike R5).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, host: "localhost" },
  preview: { port: 5173, strictPort: true, host: "localhost" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  build: { target: "es2022" },
  esbuild: { target: "es2022" },
  test: { include: ["src/**/*.test.ts"] },
  logLevel: "warn",
} as any);
