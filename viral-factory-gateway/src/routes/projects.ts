import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PersistedStudioProject } from '../core/state-store.js';
import type { RouteDeps } from './types.js';

export function registerProjectRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, requireLicense } = deps;
  const { stateStore } = ctx;

  app.get('/v1/projects', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { limit } = (req.query || {}) as { limit?: string };
    const projects = stateStore.listProjects(rec.licenseId, limit ? Number.parseInt(limit, 10) : 50);
    return {
      ok: true,
      projects: projects.map((p) => ({
        id: p.id,
        title: p.title,
        aspectRatio: p.aspectRatio,
        subtitleStyle: p.subtitleStyle,
        sceneCount: p.sceneCount,
        totalDurationSec: p.totalDurationSec,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        payload: p.payload,
      })),
    };
  });

  app.get('/v1/projects/:id', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    const project = stateStore.getProject(rec.licenseId, id);
    if (!project) {
      return reply.code(404).send({ ok: false, error: 'Proyecto no encontrado.' });
    }
    return { ok: true, project };
  });

  app.post('/v1/projects', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;

    const body = (req.body || {}) as {
      id?: string;
      title?: string;
      aspectRatio?: '9:16' | '16:9';
      subtitleStyle?: string;
      sceneCount?: number;
      totalDurationSec?: number;
      payload?: Record<string, unknown>;
    };

    const payload = body.payload && typeof body.payload === 'object' ? body.payload : (body as Record<string, unknown>);
    const rawId = typeof body.id === 'string' ? body.id.trim() : '';
    const safeId = rawId && /^[a-zA-Z0-9_-]{3,64}$/.test(rawId) ? rawId : `prj_${crypto.randomBytes(6).toString('hex')}`;
    const title = String(body.title || (payload.title as string) || 'Proyecto sin título').trim().slice(0, 120);
    const scenes = Array.isArray(payload.scenes) ? payload.scenes : [];
    const totalDurationSec =
      typeof body.totalDurationSec === 'number'
        ? body.totalDurationSec
        : Number(
            scenes
              .reduce((sum: number, s: unknown) => {
                const dur = Number((s as { durationSec?: number })?.durationSec) || 0;
                return sum + dur;
              }, 0)
              .toFixed(2)
          );

    const now = new Date().toISOString();
    const record: PersistedStudioProject = {
      id: safeId,
      licenseId: rec.licenseId,
      title,
      aspectRatio: body.aspectRatio === '16:9' || payload.aspectRatio === '16:9' ? '16:9' : '9:16',
      subtitleStyle: String(body.subtitleStyle || (payload.subtitleStyle as string) || 'hormozi'),
      sceneCount: typeof body.sceneCount === 'number' ? body.sceneCount : scenes.length,
      totalDurationSec,
      payload,
      createdAt: now,
      updatedAt: now,
    };

    const saved = stateStore.saveProject(record);
    return reply.code(200).send({ ok: true, project: saved });
  });

  app.delete('/v1/projects/:id', async (req, reply) => {
    const rec = requireLicense(req, reply);
    if (!rec) return;
    const { id } = req.params as { id: string };
    const deleted = stateStore.deleteProject(rec.licenseId, id);
    if (!deleted) {
      return reply.code(404).send({ ok: false, error: 'Proyecto no encontrado.' });
    }
    return { ok: true, deletedId: id };
  });
}
