import { t } from '@/lib/i18n'

/** Words of a pack's file name that are written in capitals. */
const CAPITALS = new Set(['nsfw', 'sfw', 'sdxl', 'sd', 'xl', '3d', 'tf', 'ai', 'ntr', 'pov'])

/** A pack as a person calls it: `styles_futa_femboy_addon.csv` is `Futa femboy add-on`. Its file's
 * name stays its identity, and stands in the tooltip. */
export function packName(source: string): string {
  const file = source.split(/[\\/]/).pop() ?? source
  const words = file
    .replace(/\.csv$/i, '')
    .replace(/^styles[_\s-]+/i, '')
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => (CAPITALS.has(word.toLowerCase()) ? word.toUpperCase() : /^add-?on$/i.test(word) ? t('add-on') : word))
  const name = words.join(' ')
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : source
}
