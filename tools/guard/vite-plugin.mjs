// Plugins de Vite para proteger credenciales. Se usan desde vite.config.ts.
import path from 'node:path';
import fs from 'node:fs';
import { createSecretGuardMiddleware, purgeSecretFiles, findLeftovers } from './secret-guard.mjs';
import { findFilesWithSecrets } from './secret-content.mjs';

/** Desarrollo y preview: 404 a rutas con credenciales o datos privados. */
export function secretGuardServePlugin() {
  const attach = (server) => { server.middlewares.use(createSecretGuardMiddleware({ publicDir: server.config && server.config.publicDir })); };
  return { name: 'vf-secret-guard-serve', enforce: 'pre', configureServer: attach, configurePreviewServer: attach };
}

/** Build: limpia credenciales copiadas desde public/ y FALLA si queda algo sensible. */
/**
 * @param {{ root: string, log?: { warn: (m: string) => void } }} options
 */
export function secretGuardBuildPlugin({ root, log = console }) {
  return {
    name: 'vf-secret-guard-build',
    apply: 'build',
    closeBundle(error) {
      if (error) return;
      const dist = path.resolve(root, 'dist');
      const result = purgeSecretFiles(dist, { projectRoot: root });
      if (result.removed.length) log.warn(`[vf-secret-guard] Eliminados de dist/ por ser credenciales: ${result.removed.join(', ')}`);
      // Claves incrustadas en archivos copiados desde public/: se quitan de dist/ (el original no se toca).
      const withKeys = findFilesWithSecrets(dist);
      for (const rel of withKeys) {
        if (fs.existsSync(path.resolve(root, 'public', rel))) {
          fs.rmSync(path.resolve(dist, rel), { force: true });
          log.warn(`[vf-secret-guard] Quitado de dist/ porque contiene una clave incrustada (muévelo fuera de public/): ${rel}`);
        } else {
          log.warn(`[vf-secret-guard] AVISO: dist/${rel} contiene algo con forma de clave. Revísalo antes de publicar.`);
        }
      }
      const left = [...result.blockedDirs, ...findLeftovers(dist)];
      if (left.length) {
        throw new Error(`[vf-secret-guard] Build detenido: dist/ contiene elementos sensibles que no se eliminan automáticamente: ${[...new Set(left)].join(', ')}. Muévelos fuera de public/ y repite el build.`);
      }
    },
  };
}
