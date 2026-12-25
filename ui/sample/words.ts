import ru from '../../nyxdiffusion/locales/ru.json'

/** t() of the sample: Russian, read from the translation itself instead of the server. */
export const t = (text: string, ...values: unknown[]) =>
  ((ru.strings as Record<string, string>)[text] || text).replace(/\{(\d+)\}/g, (all, at: string) => String(values[Number(at)] ?? all))
