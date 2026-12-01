/**
 * Общие правила запуска загрузки объектов (portfolio-sync.mjs и adminer-sync.mjs):
 *  - запуск по расписанию (--cron) пропускается, если в админке выключено «Обновлять каждую ночь»
 *    (STAY_DATA_DIR/config/sync.json: { "enabled": false });
 *  - одновременно идёт только одна загрузка (STAY_DATA_DIR/portfolio/sync.lock с номером процесса).
 */
import fs from 'node:fs';
import path from 'node:path';

const DATA = path.resolve(process.env.STAY_DATA_DIR || 'data');
const LOCK = path.join(DATA, 'portfolio', 'sync.lock');

export function syncEnabled() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'config', 'sync.json'), 'utf8'))?.enabled !== false; } catch { return true; }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** true — можно работать; false — запуск надо пропустить (причина уже напечатана). */
export function guardStart({ cron, test }) {
  if (cron && !syncEnabled()) { console.log(JSON.stringify({ status: 'skipped', reason: 'обновление по расписанию выключено в админке' })); return false; }
  if (test) return true; // проба и сверка пишут в свою папку и не мешают
  try {
    const old = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    if (old?.pid && old.pid !== process.pid && alive(old.pid)) { console.log(JSON.stringify({ status: 'skipped', reason: `уже идёт загрузка (процесс ${old.pid} с ${old.startedAt})` })); return false; }
  } catch { /* замка нет */ }
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), argv: process.argv.slice(2) }));
  const free = () => { try { if (JSON.parse(fs.readFileSync(LOCK, 'utf8')).pid === process.pid) fs.rmSync(LOCK); } catch { /* уже нет */ } };
  process.on('exit', free);
  return true;
}
