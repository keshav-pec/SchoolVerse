import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The Playwright tests point the dev server at a throw-away API (see e2e/).
const API_TARGET = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Single source of truth: the backend's shared contract (Vercel clones the whole repo).
      '@shared': path.resolve(import.meta.dirname, '../backend/src/shared/index.ts'),
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    // Resolve the contract's packages from frontend/node_modules; backend/ isn't installed on Vercel.
    dedupe: ['zod', 'libphonenumber-js'],
  },
  build: {
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks: app deploys don't bust the framework cache.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/, priority: 30 },
            { name: 'forms', test: /node_modules[\\/](zod|react-hook-form|@hookform)[\\/]/, priority: 20 },
            { name: 'ui', test: /node_modules[\\/](motion|motion-dom|motion-utils|framer-motion|radix-ui|@radix-ui|sonner|lucide-react)[\\/]/, priority: 20 },
            { name: 'vendor', test: /node_modules[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'], // e2e/ belongs to Playwright
    css: false,
    testTimeout: 15_000,
  },
  server: {
    port: 5180,
    // Same-origin API in development so httpOnly cookies just work.
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
      '/uploads': { target: API_TARGET, changeOrigin: false },
    },
  },
});
