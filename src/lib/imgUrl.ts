/**
 * Адрес уменьшенной копии картинки через свой оптимизатор (/img на сервере, /_vercel/image на Vercel).
 * Для мест, где картинка попадает в браузер не через <Image>: избранное, карточки чата.
 * Так фото идёт с нашего сервера сжатым и из кэша, а не исходником с adminer или Битрикс24.
 */
export function thumbSrc(src: string | null | undefined, w = 640): string | null {
  if (!src) return null;
  if (!import.meta.env.PROD || !/^(https:\/\/|\/(media|hero|uploads)\/)/.test(src)) return src;
  const base = import.meta.env.STAY_TARGET === 'node' ? '/img' : '/_vercel/image';
  return `${base}?url=${encodeURIComponent(src)}&w=${w}&q=75`;
}
