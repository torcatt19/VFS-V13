import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {secretGuardBuildPlugin, secretGuardServePlugin} from './tools/guard/vite-plugin.mjs';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Fase 2: nunca servir credenciales (.env*, claves, datos privados) en dev/preview.
      secretGuardServePlugin(),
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
      // Fase 2: debe ir al final. Limpia credenciales copiadas desde public/ y falla si queda algo sensible.
      secretGuardBuildPlugin({root: __dirname}),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // Fase 2: deny adicional de Vite (se repiten los patrones por defecto porque esta opción los reemplaza).
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.env*', '**/*.{key,pfx,p12}', '**/.aistudio/**', '**/viral-factory-gateway/data/**'],
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      // Las carpetas de vídeos, herramientas y repositorios no son la web: vigilarlas gastaba CPU y podía recargar la página durante un render.
      watch: process.env.DISABLE_HMR === 'true' ? null : {ignored: ['**/viral-factory-gateway/**', '**/tools/**', '**/vendor/**', '**/vfs_stickman_repo/**', '**/vfs_rigs/**', '**/data/**', '**/backups/**', '**/patch_approved_2026-12-16/**', '**/*bak*']},
    },
  };
});
