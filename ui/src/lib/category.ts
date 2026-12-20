/** The color of a category, worked out from its name: the rule of Style Grid
 * (sd-webui-style-organizer, ui/src/store/stylesStore.ts, getCategoryColor), so that a category
 * has the same color in both tools. The hash picks one of 30 slots; each slot is a token,
 * --cat-0 to --cat-29, in the order of Style Grid's palettes. Neither the rule nor the order of
 * the slots may change: the color of every category depends on both. */
export function categorySlot(category: string): number {
  const name = category || 'OTHER'
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash)
    hash = hash & hash // to a 32-bit integer
  }
  return Math.abs(hash * 2654435761) % 30
}

export const categoryColor = (category: string) => `hsl(var(--cat-${categorySlot(category)}))`

/** A category as the page writes it: never in capitals (packs often name them PLACE or
 * HAIR_COLOUR), underscores as spaces. A name with lower case letters is left as it is. */
export function categoryName(category: string): string {
  const words = category.replace(/_/g, ' ').trim()
  if (words !== words.toUpperCase()) return words
  return words.charAt(0) + words.slice(1).toLowerCase()
}
