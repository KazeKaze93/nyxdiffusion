import { useEffect } from 'react'
import { api } from './api'
import type { Options } from './types'

/** How a mark is painted: its shape cut out of a square in the color of the text around it.
 * A mark without a mask is the plain character, asked to be drawn as text and not as a color emoji. */
const MARK_RULES =
  '.cl-mark{display:inline-block;width:1em;height:1em;background-color:currentColor;' +
  '-webkit-mask-size:contain;mask-size:contain;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;' +
  '-webkit-mask-position:center;mask-position:center}' +
  '.cl-mark-char{font-variant-emoji:text}'

/** The family a font's name is drawn in, once its style sheet is on the page. */
export function familyOf(options: Options | null, name: string | undefined): string | undefined {
  const index = name ? (options?.fonts.indexOf(name) ?? -1) : -1
  return index < 0 ? undefined : `'clf-${index}', sans-serif`
}

/** What the page draws with that only the server has: the fonts, so a list can show each entry
 * in its own font, and the shapes of the marks, so a button shows what will be drawn. Both go
 * into one style sheet, written when the options arrive.
 *
 * Returns the font family to draw a font's name in, or undefined for a name that is not a font. */
export function useAssetStyles(options: Options | null) {
  return (name: string) => familyOf(options, name)
}

/** Put that style sheet on the page while the station is there. */
export function useAssetSheet(options: Options | null) {
  useEffect(() => {
    if (!options) return
    const style = document.createElement('style')
    const fonts = options.fonts
      .map((name, index) => `@font-face{font-family:'clf-${index}';src:url('${api.fontUrl(name)}');font-display:swap}`)
      .join('')
    const marks = (options.marks ?? [])
      .map((mark, index) => `.cl-mark-${index}{-webkit-mask-image:url("${mark.mask}");mask-image:url("${mark.mask}")}`)
      .join('')
    style.textContent = fonts + MARK_RULES + marks
    document.head.appendChild(style)
    return () => style.remove()
  }, [options])
}
