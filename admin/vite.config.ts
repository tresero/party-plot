/// <reference types="vitest/config" />
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Served by Caddy at https://studio.mayulienterprises.com/ (static files, see build.sh). In development (npm run dev)
// /api and /passkey go to the local PostgREST and passkeyd, as Caddy does in production.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:3013", rewrite: (p) => p.replace(/^\/api/, "") },
      "/passkey": { target: "http://127.0.0.1:3014", rewrite: (p) => p.replace(/^\/passkey/, "") },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    css: false,
  },
});
