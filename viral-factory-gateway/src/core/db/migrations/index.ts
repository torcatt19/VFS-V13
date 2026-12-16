import type { Migration } from '../migrator.js';
import { migration0001 } from './0001_foundation.js';
import { migration0002 } from './0002_studio_state.js';
import { migration0003 } from './0003_event_log_hardening.js';

/** Lista ordenada y consecutiva. Una migracion aplicada NUNCA se edita: se anade una nueva. */
export const MIGRATIONS: Migration[] = [migration0001, migration0002, migration0003];
