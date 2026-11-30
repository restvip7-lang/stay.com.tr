import type { APIRoute } from 'astro';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../../lib/store';

// Курсы к евро для переключателя валют на карточке объекта (цена в HTML — всегда EUR).
// На своём сервере — те же курсы, по которым ночью пересчитаны цены объектов (portfolio/fx-rates.json, раз в сутки);
// если файла нет (Vercel, первый запуск) — курсы ЕЦБ, обновляем раз в сутки.
let memo: { at: number; rates: Record<string, number> } | null = null;

async function savedRates(): Promise<Record<string, number> | null> {
  try { const j = JSON.parse(await fs.readFile(path.join(dataDir(), 'portfolio', 'fx-rates.json'), 'utf8')); return j?.rates ?? null; } catch { return null; }
}

export const GET: APIRoute = async () => {
  const saved = await savedRates();
  if (!saved && (!memo || Date.now() - memo.at > 20 * 3600_000)) {
    try {
      const xml = await (await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', { signal: AbortSignal.timeout(5000) })).text();
      const rates: Record<string, number> = {};
      for (const m of xml.matchAll(/currency='([A-Z]{3})' rate='([\d.]+)'/g)) rates[m[1]] = Number(m[2]);
      if (Object.keys(rates).length) memo = { at: Date.now(), rates };
    } catch { /* оставляем прошлые курсы */ }
  }
  return new Response(JSON.stringify({ base: 'EUR', source: saved ? 'daily' : 'ECB', rates: saved ?? memo?.rates ?? {} }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'cdn-cache-control': 'public, s-maxage=21600' },
  });
};
