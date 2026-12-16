import crypto from 'node:crypto';
import type { EngineId, GatewayConfig, LicenseConfigEntry } from './config.js';
import { safeTokenEqual } from './security.js';
import type { CreditLedgerEntry, PersistentStateStore } from './state-store.js';

export interface LicenseUsageSnapshot {
  licenseId: string;
  plan: string;
  monthlyCredits: number;
  creditsUsed: number;
  creditsRemaining: number;
  requestsByEngine: Record<EngineId, number>;
  lastUsedAt: string | null;
}

export interface InternalLicenseRecord {
  entry: LicenseConfigEntry;
  licenseId: string;
  creditsUsed: number;
  requestsByEngine: Record<EngineId, number>;
  lastUsedAt: string | null;
}

export interface CreditChargeMeta {
  reason?: string;
  jobId?: string;
  projectId?: string;
  estimatedCostUsd?: number;
}

export class AuthManager {
  private readonly records: InternalLicenseRecord[] = [];
  private readonly adminApiKey: string;
  private readonly stateStore?: PersistentStateStore;

  constructor(config: GatewayConfig, stateStore?: PersistentStateStore) {
    this.adminApiKey = config.adminApiKey;
    this.stateStore = stateStore;
    config.licenses.forEach((entry, idx) => {
      const suffix = entry.token.length > 6 ? entry.token.slice(-4) : String(idx + 1);
      const licenseId = `lic_${idx + 1}_${suffix}`;
      const persisted = stateStore?.getLicenseState(licenseId);
      this.records.push({
        entry,
        licenseId,
        creditsUsed: persisted?.creditsUsed ?? 0,
        requestsByEngine: {
          ingest: persisted?.requestsByEngine?.ingest ?? 0,
          ai: persisted?.requestsByEngine?.ai ?? 0,
          media: persisted?.requestsByEngine?.media ?? 0,
          render: persisted?.requestsByEngine?.render ?? 0,
        },
        lastUsedAt: persisted?.lastUsedAt ?? null,
      });
    });
  }

  private persistRecord(record: InternalLicenseRecord): void {
    if (!this.stateStore) return;
    this.stateStore.saveLicenseState(record.licenseId, {
      creditsUsed: record.creditsUsed,
      requestsByEngine: { ...record.requestsByEngine },
      lastUsedAt: record.lastUsedAt,
    });
  }

  authenticateBearer(authHeader: string | undefined): InternalLicenseRecord | null {
    if (!authHeader) return null;
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const token = match[1].trim();
    if (!token) return null;

    for (const rec of this.records) {
      if (safeTokenEqual(token, rec.entry.token)) {
        return rec;
      }
    }
    return null;
  }

  authenticateAdmin(adminHeader: string | undefined): boolean {
    if (!this.adminApiKey || !adminHeader) return false;
    return safeTokenEqual(adminHeader.trim(), this.adminApiKey);
  }

  getByLicenseId(licenseId: string): InternalLicenseRecord | undefined {
    return this.records.find((r) => r.licenseId === licenseId);
  }

  consumeCredits(
    record: InternalLicenseRecord,
    engine: EngineId,
    cost: number,
    meta?: CreditChargeMeta
  ): boolean {
    const safeCost = Math.max(0, cost);
    const remaining = Math.max(0, record.entry.monthlyCredits - record.creditsUsed);
    if (safeCost > 0 && remaining < safeCost) {
      return false;
    }
    record.creditsUsed += safeCost;
    record.requestsByEngine[engine] = (record.requestsByEngine[engine] || 0) + 1;
    record.lastUsedAt = new Date().toISOString();
    this.persistRecord(record);

    if (safeCost > 0 && this.stateStore) {
      this.stateStore.appendCreditLedger({
        id: `crd_${crypto.randomBytes(5).toString('hex')}`,
        licenseId: record.licenseId,
        engine,
        delta: -safeCost,
        reason: meta?.reason || `${engine}_charge`,
        jobId: meta?.jobId,
        projectId: meta?.projectId,
        estimatedCostUsd:
          typeof meta?.estimatedCostUsd === 'number'
            ? Number(Math.max(0, meta.estimatedCostUsd).toFixed(4))
            : undefined,
        timestamp: record.lastUsedAt,
      });
    }
    return true;
  }

  refundCredits(
    recordOrLicenseId: InternalLicenseRecord | string,
    engine: EngineId,
    cost: number,
    meta?: CreditChargeMeta
  ): boolean {
    const record =
      typeof recordOrLicenseId === 'string'
        ? this.getByLicenseId(recordOrLicenseId)
        : recordOrLicenseId;
    const safeCost = Math.max(0, cost);
    if (!record || safeCost <= 0) return false;

    record.creditsUsed = Math.max(0, record.creditsUsed - safeCost);
    this.persistRecord(record);

    if (this.stateStore) {
      this.stateStore.appendCreditLedger({
        id: `crf_${crypto.randomBytes(5).toString('hex')}`,
        licenseId: record.licenseId,
        engine,
        delta: +safeCost,
        reason: meta?.reason || `${engine}_refund_on_failure`,
        jobId: meta?.jobId,
        projectId: meta?.projectId,
        estimatedCostUsd:
          typeof meta?.estimatedCostUsd === 'number'
            ? Number((-Math.abs(meta.estimatedCostUsd)).toFixed(4))
            : undefined,
        timestamp: new Date().toISOString(),
      });
    }
    return true;
  }

  getLedger(record: InternalLicenseRecord, limit = 50): CreditLedgerEntry[] {
    if (!this.stateStore) return [];
    return this.stateStore.getCreditLedger(record.licenseId, limit);
  }

  snapshot(record: InternalLicenseRecord): LicenseUsageSnapshot {
    const remaining = Math.max(0, record.entry.monthlyCredits - record.creditsUsed);
    return {
      licenseId: record.licenseId,
      plan: record.entry.plan,
      monthlyCredits: record.entry.monthlyCredits,
      creditsUsed: record.creditsUsed,
      creditsRemaining: remaining,
      requestsByEngine: { ...record.requestsByEngine },
      lastUsedAt: record.lastUsedAt,
    };
  }
}
