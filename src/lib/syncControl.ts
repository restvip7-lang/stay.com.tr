/**
 * Обновление объектов из админки: включить/выключить ночную загрузку (cron в 02:00 МСК с флагом --cron)
 * и запустить загрузку сейчас. Флаг лежит в STAY_DATA_DIR/config/sync.json, его читает scripts/sync-guard.mjs.
 * Только для своего сервера (на Vercel загрузки нет).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, readJson, writeJson } from './store';
import { snapshotInfo } from './portfolioSnapshot';

export interface SyncStatus {
  enabled: boolean;
  source: 'adminer' | 'portfolio';
  running: { pid: number; startedAt: string } | null;
  last: { syncedAt: string; sale: number; rental: number; errors: number; seconds: number } | null;
  changedBy?: string;
  changedAt?: string;
}

const LOCK = () => path.join(dataDir(), 'portfolio', 'sync.lock');
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function running(): SyncStatus['running'] {
  try {
    const l = JSON.parse(fs.readFileSync(LOCK(), 'utf8'));
    return l?.pid && alive(l.pid) ? { pid: l.pid, startedAt: l.startedAt } : null;
  } catch {
    return null;
  }
}

export async function syncStatus(): Promise<SyncStatus> {
  const cfg = ((await readJson<{ enabled?: boolean; changedBy?: string; changedAt?: string }>('config/sync.json')) ?? {});
  const m = snapshotInfo();
  return {
    enabled: cfg.enabled !== false,
    source: String(process.env.STAY_SYNC_SOURCE || '').toLowerCase() === 'adminer' ? 'adminer' : 'portfolio',
    running: running(),
    last: m?.syncedAt ? { syncedAt: m.syncedAt, sale: m.sale ?? 0, rental: m.rental ?? 0, errors: m.errors ?? 0, seconds: m.seconds ?? 0 } : null,
    changedBy: cfg.changedBy,
    changedAt: cfg.changedAt,
  };
}

export async function setSyncEnabled(enabled: boolean, by: string) {
  await writeJson('config/sync.json', { enabled, changedBy: by, changedAt: new Date().toISOString() }, true);
}

/** Запустить полную загрузку в фоне (тот же скрипт, что у cron). Лог — в STAY_DATA_DIR/../logs или рядом со снимком. */
export function runSyncNow(): { started: boolean; reason?: string } {
  if (running()) return { started: false, reason: 'Загрузка уже идёт' };
  const script = path.resolve('scripts', 'portfolio-sync.mjs');
  if (!fs.existsSync(script)) return { started: false, reason: 'Скрипт загрузки не найден на сервере' };
  const logDir = fs.existsSync('/home/stay/logs') ? '/home/stay/logs' : path.join(dataDir(), 'portfolio');
  fs.mkdirSync(logDir, { recursive: true });
  const out = fs.openSync(path.join(logDir, 'portfolio-sync.log'), 'a');
  const child = spawn(process.execPath, [script, '--full'], { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return { started: true };
}
