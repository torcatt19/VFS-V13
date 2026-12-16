// COPIA de tools/guard/secret-rules.mjs (el puente es un paquete independiente y no importa de ../tools).
// test/secret-rules-sync.test.mjs comprueba que ambas copias deciden igual. Si cambias una, cambia la otra.
// Reglas compartidas de "qué es secreto". Una sola fuente de verdad para el guardián de Vite,
// el respaldo y el Local Agent Bridge. No lee contenido de archivos: solo decide por nombre/ruta.

/** Plantillas de configuración sin secretos: siempre se conservan. */
const SAFE_EXAMPLE = /^\.env\.(example|sample|template|dist)$/i;

/** Nombres de archivo que contienen o pueden contener credenciales. */
const CREDENTIAL_FILE =
  /^(\.env([._-].*)?|.*\.(pem|key|pfx|p12|kdbx|ppk|token|secret)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|\.pgpass|credentials?(\.json)?|secrets?\.(json|ya?ml|txt|env)|tokens\.json|bridge\.config\.json)$/i;

/** Estado privado local: no es una credencial (se respalda) pero nunca se publica ni se sirve. */
const PRIVATE_STATE_FILE = /^(gateway-state\.json)$/i;

/** Directorios cuyo contenido son credenciales. */
export const CREDENTIAL_DIR_NAMES = Object.freeze(['.ssh', '.aws', '.gnupg', 'secrets', '_cuarentena_credenciales']);

/** Directorios que nunca deben servirse ni publicarse (credenciales + estado privado/local). */
export const PUBLISH_BLOCKED_DIR_NAMES = Object.freeze([...CREDENTIAL_DIR_NAMES, '.aistudio', '_respaldos']);

/** Secuencias de segmentos consecutivas que identifican datos privados del proyecto. */
export const PUBLISH_BLOCKED_SEQUENCES = Object.freeze([
  ['viral-factory-gateway', 'data'],
  ['viral-factory-bridge', 'data'],
]);

export function isSafeExampleName(name) {
  return SAFE_EXAMPLE.test(String(name).trim());
}

/** Credencial: se excluye de respaldos normales y de dist/, y nunca llega a un agente. */
export function isCredentialFileName(name) {
  const n = String(name).trim();
  if (isSafeExampleName(n)) return false;
  return CREDENTIAL_FILE.test(n);
}

/** Credencial o estado privado: no se sirve por HTTP ni se publica. */
export function isSecretFileName(name) {
  const n = String(name).trim();
  if (isSafeExampleName(n)) return false;
  return CREDENTIAL_FILE.test(n) || PRIVATE_STATE_FILE.test(n);
}

export function splitSegments(p) {
  return String(p).replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
}

/** Directorio de credenciales (se excluye de respaldos y de la lectura por agentes). */
export function isCredentialDirName(name) {
  return CREDENTIAL_DIR_NAMES.includes(String(name).toLowerCase());
}

/** ¿Algún segmento de la ruta relativa es un directorio bloqueado para publicación? */
export function hasPublishBlockedSegment(relPath) {
  const segs = splitSegments(relPath).map((s) => s.toLowerCase());
  if (segs.some((s) => PUBLISH_BLOCKED_DIR_NAMES.includes(s))) return true;
  return PUBLISH_BLOCKED_SEQUENCES.some((seq) => {
    for (let i = 0; i + seq.length <= segs.length; i += 1) {
      if (seq.every((part, j) => segs[i + j] === part)) return true;
    }
    return false;
  });
}

/** Ruta relativa (de archivo) que no debe servirse ni publicarse. */
export function isPublishBlockedPath(relPath) {
  const segs = splitSegments(relPath);
  if (segs.length === 0) return false;
  if (isSecretFileName(segs[segs.length - 1])) return true;
  if (segs.slice(0, -1).some((s) => isSecretFileName(s))) return true; // carpeta con nombre de credencial
  return hasPublishBlockedSegment(relPath);
}
