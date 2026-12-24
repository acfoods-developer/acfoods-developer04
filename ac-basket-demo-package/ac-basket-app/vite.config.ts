import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function swPrecachePlugin(): Plugin {
  return {
    name: 'ac-sw-precache',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(__dirname, 'dist/client');
      const assetsDir = path.join(outDir, 'assets');
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) return;
      const assetFiles = fs
        .readdirSync(assetsDir)
        .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
        .sort()
        .map((f) => `/assets/${f}`);
      const hash = crypto
        .createHash('sha1')
        .update(assetFiles.join('|'))
        .digest('hex')
        .slice(0, 8);
      const swSrc = fs
        .readFileSync(swPath, 'utf8')
        .replace(
          /const CACHE_NAME = ['"][^'"]+['"];/,
          `const CACHE_NAME = 'ac-basket-shell-v47-${hash}';`,
        )
        .replace('const BUILT_ASSETS = [];', `const BUILT_ASSETS = ${JSON.stringify(assetFiles)};`);
      fs.writeFileSync(swPath, swSrc);
    },
  };
}

export default defineConfig({
  plugins: [react(), swPrecachePlugin()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/')) {
            if (norm.includes('/node_modules/fflate/')) return 'xlsx-vendor';
            return 'vendor';
          }
          if (norm.includes('/src/client/lib/export.ts') || norm.includes('/src/shared/xlsx.ts')) {
            return 'export-tools';
          }
          if (norm.includes('/src/client/components/Illustrations.tsx')) {
            return 'illustrations';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/health': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
