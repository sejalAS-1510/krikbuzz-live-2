import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_PRECACHE_EXT = new Set(['.js', '.css', '.woff2', '.png', '.svg', '.webmanifest']);

const collectPrecacheFiles = (distDir) => {
  const urls = new Set(['/', '/index.html']);

  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      const rel = path.relative(distDir, fullPath).replace(/\\/g, '/');
      if (rel === 'sw.js') continue;
      const ext = path.extname(rel).toLowerCase();
      if (ALLOWED_PRECACHE_EXT.has(ext)) {
        urls.add(`/${rel}`);
      }
    }
  };

  walk(distDir);
  return [...urls].sort();
};

const krikbuzzPwaPlugin = () => ({
  name: 'krikbuzz-pwa-service-worker',
  apply: 'build',
  closeBundle() {
    const distDir = path.resolve(__dirname, 'dist');
    const templatePath = path.resolve(__dirname, 'sw.js');
    if (!fs.existsSync(distDir) || !fs.existsSync(templatePath)) {
      return;
    }

    const precacheUrls = collectPrecacheFiles(distDir);
    const hash = crypto.createHash('sha256');
    for (const relUrl of precacheUrls) {
      hash.update(relUrl);
      const filePath = relUrl === '/' ? path.join(distDir, 'index.html') : path.join(distDir, relUrl.slice(1));
      if (fs.existsSync(filePath)) {
        hash.update(fs.readFileSync(filePath));
      }
    }
    const cacheVersion = hash.digest('hex').slice(0, 12);

    const template = fs.readFileSync(templatePath, 'utf8');
    const output = template
      .replace('__CACHE_VERSION__', cacheVersion)
      .replace('__PRECACHE_URLS__', JSON.stringify(precacheUrls, null, 2));

    fs.writeFileSync(path.join(distDir, 'sw.js'), output, 'utf8');
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), krikbuzzPwaPlugin()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:5000',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
