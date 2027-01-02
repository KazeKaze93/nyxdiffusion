import { modelFile } from '@/lib/captions'
import { t } from '@/lib/i18n'
import { addedNames, addedOf } from '@/lib/recipeParts'
import { isSet } from '@/lib/seeds'
import { detailsOn, finishingSentence } from '@/lib/loras'
import { KIND_LABELS } from '@/stations/compare/axisKinds'
import type { AxisForm, LoraChip, Recipe, RecipeFile, RecipePart } from '@/types'

/* What a recipe holds and needs, in words: the table of recipes, the window of one opened from a
 * file and the one it is handed over in say it the same way. */

export interface Content {
  part: RecipePart
  label: string
  text: string
}

const axisWords = (form?: AxisForm) =>
  !form || form.kind === 'none' ? '' : form.kind.startsWith('cards:') ? t('styles of {0}', form.kind.slice(6)) : (KIND_LABELS[form.kind] ?? form.kind)

/** What a recipe holds, part by part. */
export function contents(recipe: Pick<Recipe, 'request' | 'finish' | 'axes'> & { request: { loras?: LoraChip[] } }, detail: { name: string }[]): Content[] {
  const request = recipe.request
  const found: Content[] = []
  const add = (part: RecipePart, label: string, said: (string | number | false | undefined | null)[]) => {
    const text = said.filter(Boolean).join(' · ')
    if (text) found.push({ part, label, text })
  }
  add('prompt', t('Prompts and LoRAs'), [request.prompt, request.negative && t('negative: {0}', request.negative), ...(request.loras ?? []).map((chip) => chip.name), addedNames(addedOf(request, ['prompt']))])
  add('styles', t('Styles ({0})', request.cards.length), request.cards.map((card) => card.title || card.name))
  add('model', t('Checkpoint'), [request.model && modelFile(request.model), request.mix?.model && t('with {0} mixed in', modelFile(request.mix.model)), request.switch?.model && t('then {0}', modelFile(request.switch.model))])
  add('settings', t('Generation settings'), [
    request.width && request.height && `${request.width} × ${request.height}`,
    request.steps && t('{0} {0|step|steps}', request.steps),
    request.cfg && `CFG ${request.cfg}`,
    request.sampler,
    request.scheduler,
    addedNames(addedOf(request, ['settings'])),
  ])
  add('seed', t('Seed'), [request.seed !== undefined && isSet(request.seed) && String(request.seed)])
  if (recipe.finish?.scale)
    add('finish', t('Hires fix'), [
      finishingSentence({
        upscaler: recipe.finish.upscaler,
        scale: recipe.finish.scale,
        denoise: recipe.finish.denoise,
        steps: recipe.finish.hires_steps,
        enlargeOnly: recipe.finish.enlarge_only,
        tiles: recipe.finish.tiles,
        details: detailsOn(recipe.finish, detail),
        poseKept: recipe.finish.pose,
      }),
    ])
  add('axes', t('Axes of X/Y/Z plot'), [[recipe.axes?.x, recipe.axes?.y, recipe.axes?.z].map(axisWords).filter(Boolean).join(' × ')])
  return found
}

export const FILE_WORDS: Record<RecipeFile['kind'], string> = { checkpoint: t('Checkpoint'), lora: 'LoRA', vae: 'VAE', controlnet: 'ControlNet', upscaler: t('Upscaler'), addon: t('Add-on') }

/** A file of a recipe that is here, or may be: only the others are left out when it is used. */
export const isHere = (file: RecipeFile) => file.state === 'here' || (file.state === 'unread' && file.local)

const WAYS: Record<string, string> = { style: t('Style'), character: t('Character'), face: t('Face'), pose: t('Pose'), depth: t('Depth') }

/** What a unit of ControlNet or a reference is called: its type, as ControlNet writes it. */
export const wayOf = (kind: unknown) => WAYS[String(kind)] ?? String(kind ?? '').replace(/^./, (first) => first.toUpperCase())

/** The address of a file's page, made here from its site and numbers. */
export const pageOf = (page: RecipeFile['page']) =>
  !page ? '' : page.site === 'civitai' ? `https://civitai.com/models/${page.model}?modelVersionId=${page.version}` : `https://huggingface.co/${page.repo}/blob/main/${page.file.split('/').map(encodeURIComponent).join('/')}`
