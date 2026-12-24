/// <reference types="vitest/config" />
// The web application: built into build/web-app and served by the local web server at /app/.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here('.'),
  base: '/app/',
  plugins: [react(), tailwindcss()],
  build: { outDir: here('../../../build/web-app'), emptyOutDir: true, sourcemap: false, license: { fileName: 'third-party-licenses.md' }, chunkSizeWarningLimit: 900 },
  test: { environment: 'jsdom', include: ['src/**/*.test.tsx', 'src/**/*.test.ts'], root: here('.'), setupFiles: ['src/test-setup.ts'] },
});
