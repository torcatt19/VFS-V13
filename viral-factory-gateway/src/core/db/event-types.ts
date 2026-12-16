/**
 * Vocabulario de eventos (version 1). Un evento = un hecho ya ocurrido y confirmado.
 *
 * EMITIDOS HOY por el Gateway:  project.*, job.*, credits.*, admin.*, security.denied
 * EMITIDOS por la cola durable: queue.*
 * RESERVADOS (el Gateway aun no tiene runtime de agentes; el Command Center los emitira cuando exista): agent.*
 */
export const EVENT_TYPES = {
  // Proyectos (emitidos desde PgStateStore al confirmar la escritura)
  projectCreated: 'project.created',
  projectUpdated: 'project.updated',
  projectDeleted: 'project.deleted',
  // Jobs del Gateway (render, etc.)
  jobCreated: 'job.created',
  jobProcessing: 'job.processing',
  jobCompleted: 'job.completed',
  jobFailed: 'job.failed',
  // Creditos
  creditsCharged: 'credits.charged',
  creditsRefunded: 'credits.refunded',
  // Cola durable
  queueEnqueued: 'queue.enqueued',
  queueClaimed: 'queue.claimed',
  queueCompleted: 'queue.completed',
  queueRetry: 'queue.retry_scheduled',
  queueDead: 'queue.dead',
  queueRecovered: 'queue.recovered',
  queueCancelled: 'queue.cancelled',
  // Administracion y seguridad (workspace de sistema)
  adminEngineUpdated: 'admin.engine.updated',
  adminKeysReset: 'admin.keys.reset',
  securityDenied: 'security.denied',
  // Reservados para el runtime de agentes (NO emitidos todavia)
  agentStateChanged: 'agent.state_changed',
} as const;

/** Los slugs de licencia empiezan por "lic_"; el prefijo "sys:" no puede colisionar con ellos. */
export const SYSTEM_WORKSPACE_SLUG = 'sys:system';
