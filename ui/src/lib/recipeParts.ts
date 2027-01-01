import { t } from '@/lib/i18n'
import type { RecipePart, SheetRequest } from '@/types'

/* What a recipe may hold, and what of the request is each part's (the server's recipes.rs PARTS;
 * the LoRAs of the prompt go with it). */

export const RECIPE_PARTS: RecipePart[] = ['prompt', 'styles', 'model', 'settings', 'seed', 'finish', 'axes']
const KEYS: Record<RecipePart, (keyof SheetRequest)[]> = {
  prompt: ['prompt', 'negative', 'loras', 'regions'],
  styles: ['cards'],
  model: ['model', 'prediction', 'shift', 'guidance', 'mix', 'switch', 'clipSkip', 'vae'],
  settings: ['width', 'height', 'steps', 'cfg', 'count', 'batch', 'sampler', 'scheduler', 'sampling', 'controls', 'refs', 'transparent', 'seamless', 'asWritten'],
  seed: ['seed', 'variation', 'subseed'],
  finish: [],
  axes: [],
}

/** Reference images, ControlNet and regions of a request, whether it has any. */
const ADDED = {
  refs: (request: Partial<SheetRequest>) => !!request.refs?.length,
  controls: (request: Partial<SheetRequest>) => !!request.controls?.length,
  regions: (request: Partial<SheetRequest>) => !!request.regions?.prompts?.length,
}
type Added = keyof typeof ADDED
const ADDED_NAMES: Record<Added, string> = { refs: t('Reference images'), controls: 'ControlNet', regions: t('Regional Prompter') }

/** Which of them it has, of the parts named. */
export const addedOf = (request: Partial<SheetRequest>, parts = RECIPE_PARTS) =>
  (Object.keys(ADDED) as Added[]).filter((key) => parts.some((part) => KEYS[part].includes(key)) && ADDED[key](request))
export const addedNames = (keys: Added[]) => keys.map((key) => ADDED_NAMES[key]).join(', ')

/** What of a request belongs to `parts`. Of reference images, ControlNet and regions only those it has: a recipe
 * without them says nothing of the form's. */
export function partsOf(request: SheetRequest, parts: RecipePart[]): Partial<SheetRequest> {
  return Object.fromEntries(parts.flatMap((part) => KEYS[part]).filter((key) => !(key in ADDED) || ADDED[key as Added](request)).map((key) => [key, request[key]]))
}
