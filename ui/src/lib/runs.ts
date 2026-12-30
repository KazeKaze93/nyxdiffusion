import { t } from '@/lib/i18n'

import table from './runs.json'

/* What of the sites' models this program can put together, by the names the sites use. The table
 * is held to the engine's own families by tests/test_runs_here.py. */

interface Family {
  name: string
  /** The engine's own key; none for one it does not put together. */
  family?: string
  civitai: string[]
  hub: string
  needs?: Partial<Record<'text_encoders' | 'vae' | 'clip_vision' | 'checkpoints', string[]>>
  /** No family of the program's own, but ComfyUI's core knows it: drawn with untried (nyxdiffusion/others.py). */
  core?: boolean
}
const FAMILIES = (table as Family[]).map((one) => ({ ...one, says: new RegExp(one.hub) }))

/** Names as they are written everywhere: `FLUX.2_dev` and `flux2-dev` read alike. */
const plain = (name: string) => name.toLowerCase().replace(/[\s_.]+/g, '-')

/** The family some names tell, the surest name first; null when none does. */
export const familyBy = (names: (string | null | undefined)[]): Family | null => {
  for (const name of names) {
    const found = name && FAMILIES.find((one) => one.says.test(plain(name)))
    if (found) return found
  }
  return null
}
/** The family of a base model as Civitai writes it. */
export const familyOfBase = (base: string | null | undefined): Family | null => FAMILIES.find((one) => !!base && one.civitai.includes(base)) ?? null

/** The names Civitai has for a base model of the index (`Qwen-Image` is `Qwen` there). */
export const civitaiNames = (base: string): string[] => FAMILIES.find((one) => one.name === base)?.civitai ?? []

/** `no`: not put together here. `maybe`: ComfyUI's core knows it, not tried here. '' : it runs, or nothing is known. */
export const unfit = (family: Family | null): 'no' | 'maybe' | '' => (!family || family.family ? '' : family.core ? 'maybe' : 'no')

export const UNFIT_WORDS = { no: t('Does not run here'), maybe: t('Not tried here') }
export const unfitWhy = (family: Family, how: 'no' | 'maybe') =>
  how === 'no'
    ? t('NyxDiffusion does not run {0} models yet. The file can still be downloaded.', family.name)
    : t('NyxDiffusion was not tried with {0} models. ComfyUI knows them, so a picture model of this family can make pictures from a prompt. It needs its text encoder and VAE.', family.name)

/** The parts a family needs beside its model, in words: `Text encoder qwen_3_4b, VAE ae`. */
export const partWords = (family: Family | null, without: string[] = []) => {
  const words = { text_encoders: t('Text encoder'), vae: 'VAE', clip_vision: 'CLIP Vision', checkpoints: t('Checkpoint') }
  return (Object.keys(words) as (keyof typeof words)[])
    .filter((kind) => family?.needs?.[kind] && !without.includes(kind))
    .map((kind) => `${words[kind]} ${family!.needs![kind]!.join(' + ')}`)
    .join(', ')
}
