import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The app is published to GitHub Pages as a static bundle, so `base` has to
 * match the repository path when it is served from a project page. Set
 * VITE_BASE_PATH in CI; it defaults to '/' for local dev and a custom domain.
 */
export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // data/resume.json lives at the repo root, two levels above this app.
    // Vite refuses to serve files outside its root without this.
    fs: { allow: ['../..'] },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // three.js is a ~960kB chunk by itself. That is expected and deliberate:
    // it is split out and loaded lazily, so it never blocks first paint. The
    // default 500kB warning would flag it on every build for no action.
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // three.js is large and changes rarely; splitting it means a content
        // edit does not invalidate the whole bundle in a visitor's cache.
        manualChunks: {
          three: ['three', '@react-three/fiber', '@react-three/drei'],
        },
      },
    },
  },
});
