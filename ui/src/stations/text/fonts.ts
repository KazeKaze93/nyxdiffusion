import { api } from './api'
import { t } from '@/lib/i18n'

const families = new Map<string, string>()

/** The CSS family a font of the server is shown in. The fonts are served by the extension and
 * declared once; the browser loads a font file only when something is drawn in it. */
export function fontFamilyOf(name: string) {
  return families.has(name) ? t('"{0}", sans-serif', families.get(name)) : 'inherit'
}

export function declareFonts(names: string[]) {
  const rules: string[] = []
  names.forEach((name) => {
    if (families.has(name)) return
    const family = `tf-font-${families.size}`
    families.set(name, family)
    rules.push(`@font-face { font-family: "${family}"; src: url("${api.fontUrl(name)}"); font-display: swap; }`)
  })
  if (!rules.length) return
  const style = document.createElement('style')
  style.textContent = rules.join('\n')
  document.head.appendChild(style)
}
