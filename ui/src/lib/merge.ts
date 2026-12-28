import { shortName } from '@/lib/loras'
import { t } from '@/lib/i18n'
import type { MergeRecipe } from '@/types'

const percent = (share: number) => Math.round(share * 100)

/** A merge in a few words, for a picture made on one that was not saved. `say` gives the words in
 * the page's language, or as they are, for the parameters text (merging.py `short` says the same). */
export function mergeWords(recipe: MergeRecipe, say: (text: string) => string = t): string {
  const [a, b, c] = [recipe.a, recipe.b, recipe.c].map(shortName)
  const share = percent(recipe.ratio)
  return [
    !recipe.b ? a : recipe.method === 'sum' ? `${a} ${100 - share}% + ${b} ${share}%` : `${a} + ${share}% (${b} - ${c})`,
    recipe.b && Object.keys(recipe.blocks).length ? say('By blocks') : '',
    recipe.b && recipe.clip ? `${say('Text encoder')}: ${percent(recipe.clip)}%` : '',
    recipe.loras.length ? `${say('LoRAs baked in')}: ${recipe.loras.map((one) => `${one.name} ${one.weight}`).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ')
}
