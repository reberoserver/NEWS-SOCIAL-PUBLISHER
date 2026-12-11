import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

function getAllowedDevHosts(): string[] {
  const hosts = new Set<string>(['localhost', '127.0.0.1']);
  for (const rawUrl of [process.env.APP_URL, process.env.MY_APP_URL]) {
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.hostname) {
        hosts.add(parsed.hostname);
      }
    } catch {
      // Ignore invalid URL strings in env
    }
  }
  for (const rawList of [process.env.NG_ALLOWED_HOSTS, process.env.VITE_ALLOWED_HOSTS]) {
    if (!rawList) continue;
    for (const entry of rawList.split(',')) {
      const host = entry.trim();
      if (host && host !== '*' && !host.startsWith('.')) {
        hosts.add(host);
      }
    }
  }
  return Array.from(hosts);
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: getAllowedDevHosts(),
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
