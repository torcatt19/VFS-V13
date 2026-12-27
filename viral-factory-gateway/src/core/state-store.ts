import fs from 'node:fs';
import path from 'node:path';
import type { EngineId } from './config.js';
import type { GatewayJob } from './job-store.js';
import { redactSecrets } from './security.js';

export interface CreditLedgerEntry {
  id: string;
  licenseId: string;
  engine: EngineId;
  delta: number; // negative = charge, positive = refund
  reason: string;
  jobId?: string;
  projectId?: string;
  estimatedCostUsd?: number;
  timestamp: string;
}

export interface PersistedLicenseState {
  creditsUsed: number;
  requestsByEngine: Record<EngineId, number>;
  lastUsedAt: string | null;
}

export interface PersistedMediaAsset {
  id: string;
  licenseId: string;
  kind: 'video' | 'image' | 'audio';
  provider: string;
  model?: string;
  prompt?: string;
  url: string;
  localPath?: string;
  durationSec?: number;
  aspectRatio?: string;
  jobId?: string;
  createdAt: string;
}

export interface PersistedStudioProject {
  id: string;
  licenseId: string;
  title: string;
  aspectRatio: '9:16' | '16:9';
  subtitleStyle: string;
  sceneCount: number;
  totalDurationSec: number;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface IdempotencyRecord {
  key: string;
  licenseId: string;
  jobId: string;
  createdAt: string;
}

export interface GatewayPersistedState {
  schemaVersion: number;
  updatedAt: string;
  jobs: GatewayJob[];
  idempotency: IdempotencyRecord[];
  licenses: Record<string, PersistedLicenseState>;
  creditLedger: CreditLedgerEntry[];
  assets: PersistedMediaAsset[];
  projects: PersistedStudioProject[];
}

const DEFAULT_STATE = (): GatewayPersistedState => ({
  schemaVersion: 3,
  updatedAt: new Date().toISOString(),
  jobs: [],
  idempotency: [],
  licenses: {},
  creditLedger: [],
  assets: [],
  projects: [],
});

export class PersistentStateStore {
  protected state: GatewayPersistedState;
  private readonly filePath: string | null;

  constructor(filePath?: string | null) {
    this.filePath = filePath || null;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): GatewayPersistedState {
    if (!this.filePath) return DEFAULT_STATE();
    try {
      if (!fs.existsSync(this.filePath)) {
        return DEFAULT_STATE();
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<GatewayPersistedState>;
      return {
        schemaVersion: Number(parsed.schemaVersion) || 3,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
        idempotency: Array.isArray(parsed.idempotency) ? parsed.idempotency : [],
        licenses: parsed.licenses && typeof parsed.licenses === 'object' ? parsed.licenses : {},
        creditLedger: Array.isArray(parsed.creditLedger) ? parsed.creditLedger : [],
        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      };
    } catch {
      return DEFAULT_STATE();
    }
  }

  protected sanitizeForPersistence(): GatewayPersistedState {
    return {
      ...this.state,
      jobs: this.state.jobs.map((j) => ({
        ...j,
        error: j.error ? redactSecrets(j.error) : j.error,
        logs: Array.isArray(j.logs) ? j.logs.map((l) => redactSecrets(l)) : j.logs,
      })),
      creditLedger: this.state.creditLedger.map((e) => ({
        ...e,
        reason: redactSecrets(e.reason),
      })),
    };
  }

  protected persist(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      this.state.updatedAt = new Date().toISOString();
      const safeSnapshot = this.sanitizeForPersistence();
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(safeSnapshot, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Avoid crashing request handlers on transient disk lock; state stays live in memory
    }
  }

  getFilePath(): string | null {
    return this.filePath;
  }

  /** true si los cambios se guardan fuera de memoria (archivo JSON o base de datos). */
  isPersistent(): boolean {
    return Boolean(this.filePath);
  }

  persistenceMode(): 'memory' | 'json' | 'postgres' {
    return this.filePath ? 'json' : 'memory';
  }

  getJobs(): GatewayJob[] {
    return this.state.jobs;
  }

  saveJobs(jobs: GatewayJob[]): void {
    this.state.jobs = jobs.slice(-1000);
    this.persist();
  }

  getIdempotencyRecords(): IdempotencyRecord[] {
    return this.state.idempotency;
  }

  saveIdempotencyRecords(records: IdempotencyRecord[]): void {
    this.state.idempotency = records.slice(-1500);
    this.persist();
  }

  getLicenseState(licenseId: string): PersistedLicenseState | undefined {
    return this.state.licenses[licenseId];
  }

  saveLicenseState(licenseId: string, data: PersistedLicenseState): void {
    this.state.licenses[licenseId] = data;
    this.persist();
  }

  appendCreditLedger(entry: CreditLedgerEntry): void {
    this.state.creditLedger.push({
      ...entry,
      reason: redactSecrets(entry.reason),
    });
    if (this.state.creditLedger.length > 2000) {
      this.state.creditLedger = this.state.creditLedger.slice(-2000);
    }
    this.persist();
  }

  getCreditLedger(licenseId: string, limit = 50): CreditLedgerEntry[] {
    return this.state.creditLedger
      .filter((e) => e.licenseId === licenseId)
      .slice(-Math.max(1, Math.min(200, limit)))
      .reverse();
  }

  saveAsset(asset: PersistedMediaAsset): PersistedMediaAsset {
    const idx = this.state.assets.findIndex((a) => a.id === asset.id);
    if (idx >= 0) {
      this.state.assets[idx] = asset;
    } else {
      this.state.assets.push(asset);
    }
    if (this.state.assets.length > 1000) {
      this.state.assets = this.state.assets.slice(-1000);
    }
    this.persist();
    return asset;
  }

  getAsset(id: string): PersistedMediaAsset | undefined {
    return this.state.assets.find((a) => a.id === id);
  }

  listAssets(licenseId: string, kind?: PersistedMediaAsset['kind'], limit = 60): PersistedMediaAsset[] {
    return this.state.assets
      .filter((a) => a.licenseId === licenseId && (!kind || a.kind === kind))
      .slice(-Math.max(1, Math.min(200, limit)))
      .reverse();
  }

  listProjects(licenseId: string, limit = 50): PersistedStudioProject[] {
    return this.state.projects
      .filter((p) => p.licenseId === licenseId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, Math.max(1, Math.min(100, limit)));
  }

  getProject(licenseId: string, id: string): PersistedStudioProject | undefined {
    return this.state.projects.find((p) => p.licenseId === licenseId && p.id === id);
  }

  saveProject(project: PersistedStudioProject): PersistedStudioProject {
    const idx = this.state.projects.findIndex((p) => p.licenseId === project.licenseId && p.id === project.id);
    if (idx >= 0) {
      this.state.projects[idx] = {
        ...project,
        createdAt: this.state.projects[idx].createdAt,
        updatedAt: new Date().toISOString(),
      };
    } else {
      this.state.projects.push(project);
    }
    if (this.state.projects.length > 200) {
      this.state.projects = this.state.projects.slice(-200);
    }
    this.persist();
    return this.getProject(project.licenseId, project.id)!;
  }

  deleteProject(licenseId: string, id: string): boolean {
    const before = this.state.projects.length;
    this.state.projects = this.state.projects.filter((p) => !(p.licenseId === licenseId && p.id === id));
    if (this.state.projects.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }
}
