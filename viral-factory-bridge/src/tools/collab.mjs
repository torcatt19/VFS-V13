// Gestión de tareas, comunicación entre agentes y memoria: todo por proyecto, en su carpeta privada.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { err } from '../errors.mjs';

const TASK_STATUS = ['todo', 'doing', 'blocked', 'review', 'done'];
const load = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const save = (file, data) => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, file); };
const pf = (ctx, name) => path.join(ctx.services.projects.privateDir(ctx.project.id), name);
const R = (ctx, s) => ctx.services.redactor.redactString(String(s));

export const collabTools = [
  {
    name: 'project.info', permission: 'project.read', description: 'Datos del proyecto activo y de tu rol.', schema: {},
    async handler(_a, ctx) {
      const p = ctx.project;
      return { id: p.id, name: p.name, repo: p.repo, writeAuthorized: p.write, gitCommit: p.gitCommit, protectedBranches: p.protectedBranches, autoApprove: p.autoApprove, role: { id: ctx.role.id, label: ctx.role.label, permissions: ctx.role.permissions, canWrite: ctx.role.write } };
    },
  },
  {
    name: 'task.create', permission: 'task.write', description: 'Crea una tarea del proyecto.',
    schema: { title: { type: 'string', required: true, min: 3, max: 200 }, description: { type: 'string', max: 4000 }, assignee: { type: 'string', max: 40 } },
    async handler(a, ctx) {
      if (a.assignee && !ctx.services.roles.has(a.assignee)) throw err.invalidArgs('assignee no es un rol conocido');
      const f = pf(ctx, 'tasks.json'); const db = load(f, { nextId: 1, tasks: [] });
      if (db.tasks.length >= 500) throw err.conflict('Límite de tareas alcanzado (500)');
      const now = new Date(ctx.services.clock()).toISOString();
      const t = { id: db.nextId, title: R(ctx, a.title), description: a.description ? R(ctx, a.description) : '', status: 'todo', assignee: a.assignee || null, createdBy: ctx.role.id, createdAt: now, updatedAt: now, notes: [] };
      db.nextId += 1; db.tasks.push(t); save(f, db);
      return t;
    },
  },
  {
    name: 'task.list', permission: 'task.read', description: 'Lista tareas del proyecto.',
    schema: { status: { type: 'string', enum: TASK_STATUS }, assignee: { type: 'string', max: 40 } },
    async handler(a, ctx) {
      const db = load(pf(ctx, 'tasks.json'), { tasks: [] });
      return { tasks: db.tasks.filter((t) => (!a.status || t.status === a.status) && (!a.assignee || t.assignee === a.assignee)) };
    },
  },
  {
    name: 'task.update', permission: 'task.write', description: 'Actualiza estado, responsable o añade una nota a una tarea.',
    schema: { id: { type: 'number', int: true, required: true, min: 1 }, status: { type: 'string', enum: TASK_STATUS }, assignee: { type: 'string', max: 40 }, note: { type: 'string', max: 2000 } },
    async handler(a, ctx) {
      const f = pf(ctx, 'tasks.json'); const db = load(f, { nextId: 1, tasks: [] });
      const t = db.tasks.find((x) => x.id === a.id); if (!t) throw err.notFound('Tarea no encontrada');
      if (a.assignee && !ctx.services.roles.has(a.assignee)) throw err.invalidArgs('assignee no es un rol conocido');
      if (a.status) t.status = a.status; if (a.assignee) t.assignee = a.assignee;
      if (a.note) { t.notes.push({ by: ctx.role.id, at: new Date(ctx.services.clock()).toISOString(), text: R(ctx, a.note) }); if (t.notes.length > 100) t.notes.shift(); }
      t.updatedAt = new Date(ctx.services.clock()).toISOString(); save(f, db);
      return t;
    },
  },
  {
    name: 'agent.send', permission: 'agent.message', description: 'Envía un mensaje a otro rol del mismo proyecto (comunicación entre agentes).',
    schema: { to: { type: 'string', required: true, max: 40 }, subject: { type: 'string', required: true, min: 1, max: 120 }, body: { type: 'string', required: true, max: 4000 }, taskId: { type: 'number', int: true, min: 1 } },
    async handler(a, ctx) {
      if (!ctx.services.roles.has(a.to)) throw err.invalidArgs('El destinatario no es un rol conocido');
      const f = pf(ctx, 'messages.json'); const msgs = load(f, []);
      if (msgs.length >= 1000) { const i = msgs.findIndex((m) => m.read); if (i < 0) throw err.conflict('Buzón lleno'); msgs.splice(i, 1); }
      const m = { id: crypto.randomBytes(5).toString('hex'), from: ctx.role.id, to: a.to, subject: R(ctx, a.subject), body: R(ctx, a.body), taskId: a.taskId ?? null, createdAt: new Date(ctx.services.clock()).toISOString(), read: false };
      msgs.push(m); save(f, msgs);
      return { id: m.id, to: m.to };
    },
  },
  {
    name: 'agent.inbox', permission: 'agent.message', description: 'Lee los mensajes dirigidos a tu rol.',
    schema: { unread: { type: 'boolean', default: true } },
    async handler(a, ctx) { return { messages: load(pf(ctx, 'messages.json'), []).filter((m) => m.to === ctx.role.id && (!a.unread || !m.read)) }; },
  },
  {
    name: 'agent.ack', permission: 'agent.message', description: 'Marca mensajes de tu rol como leídos.',
    schema: { ids: { type: 'array', items: 'string', required: true, max: 100 } },
    async handler(a, ctx) {
      const f = pf(ctx, 'messages.json'); const msgs = load(f, []); let n = 0;
      for (const m of msgs) if (m.to === ctx.role.id && a.ids.includes(m.id) && !m.read) { m.read = true; n += 1; }
      save(f, msgs); return { acknowledged: n };
    },
  },
  {
    name: 'memory.get', permission: 'task.read', description: 'Lee las notas persistentes del proyecto (contexto y decisiones).', schema: {},
    async handler(_a, ctx) { try { return { text: fs.readFileSync(pf(ctx, 'memory.md'), 'utf8') }; } catch { return { text: '' }; } },
  },
  {
    name: 'memory.add', permission: 'task.write', description: 'Añade una nota breve a la memoria del proyecto (no se comparte con otros proyectos).',
    schema: { text: { type: 'string', required: true, min: 3, max: 2000 } },
    async handler(a, ctx) {
      const f = pf(ctx, 'memory.md'); let cur = ''; try { cur = fs.readFileSync(f, 'utf8'); } catch { /* nueva */ }
      if (cur.length > 256 * 1024) throw err.conflict('La memoria del proyecto está llena (256 KB): resúmela primero');
      fs.appendFileSync(f, `- [${new Date(ctx.services.clock()).toISOString().slice(0, 10)} ${ctx.role.id}] ${R(ctx, a.text).replace(/\r?\n/g, ' ')}\n`);
      return { saved: true };
    },
  },
];
