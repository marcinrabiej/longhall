import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: `npm run dev` with a server reachable on localhost:8740 (locally or via ssh -L 8740) - /api, /login and the WebSocket are proxied to it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // the server accepts WebSocket upgrades only from its own origin: rewrite the browser's Origin (localhost:5173)
      '/api': { target: 'http://localhost:8740', ws: true, changeOrigin: true, configure: proxy => { proxy.on('proxyReqWs', req => { req.setHeader('origin', 'http://localhost:8740'); }); } },
      '/login': { target: 'http://localhost:8740', changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
});
