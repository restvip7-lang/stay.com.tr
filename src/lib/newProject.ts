/**
 * Новостройка-проект из adminer (как на stayproperty.com): тип «Новые проекты», несколько планировок,
 * цена «от» и площадь «от–до». В каталоге и на странице объекта показываем проектом, а не отдельной квартирой.
 */
import type { Lang } from '../i18n/config';
import { TYPE_WORDS, type TypeSlug } from './segments';
import { numL } from './format';

export interface ProjInfo {
  /** Все планировки проекта: 1+1, 2+1, 3+1… */
  rooms: string[];
  areaFrom: number | null;
  areaTo: number | null;
  /** Виды недвижимости в проекте (квартиры, дуплексы…), кроме самого «Новые проекты». */
  kinds: TypeSlug[];
  /** Название проекта из adminer по языкам (для списка «Новостройки»). */
  titles: Partial<Record<Lang, string>>;
}

export const NEW_PROJECT_WORD: Record<Lang, string> = { ru: 'Новый проект', en: 'New project', tr: 'Yeni proje', de: 'Neubauprojekt', sr: 'Novi projekat' };

export const PROJ_LABELS: Record<Lang, { layouts: string; area: string; kinds: string }> = {
  ru: { layouts: 'Планировки', area: 'Площадь', kinds: 'Вид недвижимости' },
  en: { layouts: 'Layouts', area: 'Area', kinds: 'Property types' },
  tr: { layouts: 'Planlar', area: 'Alan', kinds: 'Mülk türleri' },
  de: { layouts: 'Grundrisse', area: 'Fläche', kinds: 'Objektarten' },
  sr: { layouts: 'Rasporedi', area: 'Površina', kinds: 'Vrste nekretnina' },
};

/** «55–175 м²», «от 55 м²» или null. */
export function areaRange(lang: Lang, p: Pick<ProjInfo, 'areaFrom' | 'areaTo'>, m2: string, from: (s: string) => string): string | null {
  const a = p.areaFrom, b = p.areaTo;
  if (a && b && b > a) return `${numL(lang, a)}–${numL(lang, b)} ${m2}`;
  if (a || b) return a ? from(`${numL(lang, a)} ${m2}`) : `${numL(lang, b!)} ${m2}`;
  return null;
}

/** «Квартиры, Дуплексы». */
export const kindsText = (lang: Lang, p: Pick<ProjInfo, 'kinds'>) => p.kinds.map((k) => TYPE_WORDS[lang][k].pl).join(', ');

/** Планировки строкой: «1+1, 2+1, 3+1». */
export const roomsText = (p: Pick<ProjInfo, 'rooms'>) => p.rooms.join(', ');
