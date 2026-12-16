import type { DbPool, Queryable } from './pool.js';

export interface Workspace {
  id: string;
  slug: string;
  name: string;
}

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function assertValidSlug(slug: string): string {
  const clean = String(slug || '').trim();
  if (!SLUG_RE.test(clean)) {
    throw new Error('Slug de workspace invalido (1-128 caracteres alfanumericos, ".", "_", ":" o "-").');
  }
  return clean;
}

/** Crea el workspace si no existe (concurrencia segura) y devuelve su fila. */
export async function ensureWorkspace(db: Queryable, slug: string, name?: string): Promise<Workspace> {
  const clean = assertValidSlug(slug);
  const r = await db.query(
    `INSERT INTO workspaces (slug, name) VALUES ($1, $2)
     ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug
     RETURNING id, slug, name`,
    [clean, name || clean]
  );
  return r.rows[0] as Workspace;
}

/** Cache en memoria slug -> workspace para no consultar en cada operacion. */
export class WorkspaceRegistry {
  private readonly bySlug = new Map<string, Workspace>();
  constructor(private readonly pool: DbPool) {}

  async resolve(slug: string): Promise<Workspace> {
    const hit = this.bySlug.get(slug);
    if (hit) return hit;
    const ws = await ensureWorkspace(this.pool, slug);
    this.bySlug.set(ws.slug, ws);
    return ws;
  }

  cached(slug: string): Workspace | undefined {
    return this.bySlug.get(slug);
  }

  remember(ws: Workspace): void {
    this.bySlug.set(ws.slug, ws);
  }

  async list(): Promise<Workspace[]> {
    const r = await this.pool.query('SELECT id, slug, name FROM workspaces ORDER BY created_at');
    for (const w of r.rows as Workspace[]) this.bySlug.set(w.slug, w);
    return r.rows as Workspace[];
  }
}
