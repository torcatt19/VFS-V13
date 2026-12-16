// Errores del puente. Los mensajes públicos nunca incluyen rutas internas ni valores secretos.
export class BridgeError extends Error {
  constructor(code, message, { status = 400, details } = {}) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const err = {
  badRequest: (m, d) => new BridgeError('bad_request', m, { status: 400, details: d }),
  invalidArgs: (m, d) => new BridgeError('invalid_args', m, { status: 400, details: d }),
  unauthenticated: (m = 'Autenticación requerida') => new BridgeError('unauthenticated', m, { status: 401 }),
  tokenInvalid: (m = 'Token inválido') => new BridgeError('token_invalid', m, { status: 401 }),
  tokenExpired: () => new BridgeError('token_expired', 'Token expirado', { status: 401 }),
  tokenRevoked: () => new BridgeError('token_revoked', 'Token revocado', { status: 401 }),
  forbidden: (m = 'Permiso denegado', d) => new BridgeError('forbidden', m, { status: 403, details: d }),
  pathInvalid: (m) => new BridgeError('path_invalid', m, { status: 400 }),
  pathOutside: (m = 'La ruta queda fuera del proyecto autorizado') => new BridgeError('path_outside_project', m, { status: 403 }),
  pathDenied: (m = 'Ruta protegida: no accesible para agentes') => new BridgeError('path_denied', m, { status: 403 }),
  notFound: (m = 'No encontrado') => new BridgeError('not_found', m, { status: 404 }),
  conflict: (m, d) => new BridgeError('conflict', m, { status: 409, details: d }),
  approvalRequired: (d) => new BridgeError('approval_required', 'Esta operación requiere aprobación explícita del propietario', { status: 403, details: d }),
  tooLarge: (m) => new BridgeError('too_large', m, { status: 413 }),
  rateLimited: (retryAfterSec) => new BridgeError('rate_limited', 'Demasiadas solicitudes', { status: 429, details: { retryAfterSec } }),
  busy: (m) => new BridgeError('busy', m, { status: 429 }),
  unavailable: (m) => new BridgeError('unavailable', m, { status: 503 }),
  timeout: (m) => new BridgeError('timeout', m, { status: 504 }),
};

/** Convierte cualquier excepción en una respuesta pública segura (sin stack ni rutas internas). */
export function toPublicError(e) {
  if (e instanceof BridgeError) {
    const error = { code: e.code, message: e.message };
    if (e.details !== undefined) error.details = e.details;
    return { status: e.status, body: { ok: false, error } };
  }
  return { status: 500, body: { ok: false, error: { code: 'internal_error', message: 'Error interno del puente' } } };
}
