import type { RecipePart, SheetRequest } from '@/types'

/* What a recipe may hold, and what of the request is each part's (the server's recipes.rs PARTS;
 * the LoRAs of the prompt go with it). */

export const RECIPE_PARTS: RecipePart[] = ['prompt', 'styles', 'model', 'settings', 'seed', 'finish', 'axes']
const KEYS: Record<RecipePart, (keyof SheetRequest)[]> = {
  prompt: ['prompt', 'negative', 'loras', 'regions'],
  styles: ['cards'],
  model: ['model', 'prediction', 'shift', 'guidance', 'mix', 'switch', 'clipSkip', 'vae'],
  settings: ['width', 'height', 'steps', 'cfg', 'count', 'sampler', 'scheduler', 'sampling', 'controls', 'refs', 'transparent', 'seamless', 'asWritten'],
  seed: ['seed', 'variation', 'subseed'],
  finish: [],
  axes: [],
}

/** What of a request belongs to `parts`. */
export function partsOf(request: SheetRequest, parts: RecipePart[]): Partial<SheetRequest> {
  return Object.fromEntries(parts.flatMap((part) => KEYS[part]).map((key) => [key, request[key]]))
}
