import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

const CESIUM_FOLDERS = ['Assets', 'ThirdParty', 'Widgets', 'Workers'] as const;

function cesiumStaticPlugin(): Plugin {
  const cesiumBuildDir = path.resolve(__dirname, 'node_modules/cesium/Build/Cesium');
  let outDir = path.resolve(__dirname, 'dist');
  let isBuild = false;

  const mime = (filePath: string): string => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8';
    if (ext === '.css') return 'text/css; charset=utf-8';
    if (ext === '.json' || ext === '.geojson') return 'application/json; charset=utf-8';
    if (ext === '.wasm') return 'application/wasm';
    if (ext === '.svg') return 'image/svg+xml';
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.woff2') return 'font/woff2';
    return 'application/octet-stream';
  };

  return {
    name: 'skyrights-cesium-static',
    configResolved(config) {
      isBuild = config.command === 'build' && !process.env.VITEST;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/cesium', (req, res, next) => {
        const cleanUrl = (req.url ?? '/').split('?')[0].replace(/^\/+/, '');
        const resolved = path.resolve(cesiumBuildDir, cleanUrl);
        if (!resolved.startsWith(cesiumBuildDir)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          res.setHeader('Content-Type', mime(resolved));
          res.setHeader('X-Content-Type-Options', 'nosniff');
          fs.createReadStream(resolved).pipe(res);
          return;
        }
        next();
      });
    },
    closeBundle() {
      if (!isBuild || !fs.existsSync(cesiumBuildDir) || outDir.includes('dummy-non-existing-folder')) return;
      const targetRoot = path.join(outDir, 'cesium');
      for (const folder of CESIUM_FOLDERS) {
        const src = path.join(cesiumBuildDir, folder);
        const dest = path.join(targetRoot, folder);
        if (fs.existsSync(src)) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), cesiumStaticPlugin()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
      },
    },
  },
});
