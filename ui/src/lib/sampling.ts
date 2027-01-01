import type { Options, SamplingOption, SamplingRequest, SamplingSetting, SheetRequest } from '@/types'
import { DIT, familyName } from '@/lib/regions'
import { t } from '@/lib/i18n'
import { plainNumber } from '@/lib/seeds'

/* The sampling options of a request: which this model and host can take,
 * what blocks them, and how they are said. What the server takes is in nyxdiffusion/sampling.py
 * `clean()`; the list with its limits comes from `options.sampling`. */

const NO_OPTIONS: SamplingOption[] = []
export const LORA_IN_PART = /<(?:lora|lyco):[^>]*>/i

/** The settings that wait behind `More settings`, by option. */
export const RARE: Record<string, string[]> = {
  deepshrink: ['block_number', 'start_percent', 'downscale_after_skip', 'downscale_method', 'upscale_method'],
  fresca: ['freq_cutoff'],
  slg: ['block', 'count', 'start_percent', 'end_percent'],
}

/** Skip-layer guidance's block −1: the family's own first block. */
export const OWN_BLOCK = t('The model’s own')

/** The options this model can take, in the order they go on the model. A diffusion
 * transformer takes the options for any model and its own; anything else takes the options for
 * any model and the UNet's. */
export function listedOptions(options: Options | null, family: string): SamplingOption[] {
  const all = options?.sampling ?? NO_OPTIONS
  if (family === 'other') return NO_OPTIONS // none was tried with a model only the core knows
  const dit = DIT.has(family)
  return all.filter((option) => {
    if (option.families) return option.families.includes(family)
    if (option.models === 'unet') return !dit
    if (option.models === 'dit') return dit
    return true
  })
}

/** The names of the options that are on, in the request. */
export const onNames = (request: SheetRequest | null) => Object.keys(request?.sampling ?? {})

/** Every setting of an option as it stands: what the request changed, else the default. */
export function valuesOf(option: SamplingOption, sampling: SamplingRequest | undefined): Record<string, number | boolean | string> {
  const changed = sampling?.[option.name]
  const given = changed && changed !== true ? changed : {}
  return Object.fromEntries(option.settings.map((setting) => [setting.key, setting.key in given ? given[setting.key] : setting.default]))
}

/** A setting's value as a field shows it. */
export function shownValue(setting: SamplingSetting, value: number | boolean | string, short = false): string {
  if (setting.kind === 'bool') return value ? t('on') : t('off')
  if (setting.kind === 'choice') return String(value)
  if (setting.key === 'block' && value === -1) return short ? t('own') : OWN_BLOCK
  return String(value)
}

/** The option with one setting changed: `true` while every setting is its default, else only the changed ones. */
export function withSetting(option: SamplingOption, sampling: SamplingRequest | undefined, key: string, value: number | boolean | string): SamplingRequest {
  const now = sampling?.[option.name]
  const changed: Record<string, number | boolean | string> = now && now !== true ? { ...now } : {}
  const setting = option.settings.find((entry) => entry.key === key)
  if (setting && value === setting.default) delete changed[key]
  else changed[key] = value
  return { ...(sampling ?? {}), [option.name]: Object.keys(changed).length ? changed : true }
}

/** A number typed into a setting's field, held to its limits; null for nothing usable. */
export function settingNumber(setting: SamplingSetting, text: string): number | null {
  const parsed = Number(text)
  if (text.trim() === '' || Number.isNaN(parsed)) return null
  const held = Math.min(setting.max ?? parsed, Math.max(setting.min ?? parsed, parsed))
  return setting.whole ? Math.round(held) : held
}

/** The labels of the options that are on, in the order they go on: `HyperTile, FreeU`; '' for none. */
export function onLabels(options: Options | null, request: SheetRequest | null): string {
  const on = request?.sampling ?? {}
  return (options?.sampling ?? NO_OPTIONS)
    .filter((option) => option.name in on)
    .map((option) => option.label)
    .join(', ')
}

/** Why an option cannot go with the rest of the request, as the line in its row; '' when it can. */
export function clashLine(option: SamplingOption, request: SheetRequest | null): string {
  const regions = request?.regions
  if (!regions) return ''
  if (option.clash === 'bound' && (regions.bound ?? 0) > 0) return t('Not with regions kept apart.')
  if (option.clash === 'regions') return t('Not with regions.')
  if (option.regionLora && regions.prompts.some((words) => LORA_IN_PART.test(words))) return t('Not with a LoRA in a region.')
  return ''
}

/** The options that are on and clash with the request's regions as an action leaves them
 * (bound or any regions, not a LoRA typed into a part: typing turns nothing off). */
export function clashingOn(options: Options | null, request: SheetRequest): SamplingOption[] {
  const on = request.sampling ?? {}
  return (options?.sampling ?? NO_OPTIONS).filter((option) => {
    const line = option.name in on && option.clash ? clashLine(option, request) : ''
    return line && line !== t('Not with a LoRA in a region.')
  })
}

/** What the notice says of an option turned off by a regions action. */
export const clashNotice = (option: SamplingOption) =>
  option.clash === 'regions' ? t('{0} is off: it can’t go with regions.', option.label) : t('{0} is off: it can’t go with regions kept apart.', option.label)

/** The options that are on and that the model `model` cannot take. */
export function droppedFor(options: Options | null, request: SheetRequest, model: string): SamplingOption[] {
  const family = options?.modelDefaults?.[model]?.family ?? ''
  const listed = new Set(listedOptions(options, family).map((option) => option.name))
  const on = request.sampling ?? {}
  return (options?.sampling ?? NO_OPTIONS).filter((option) => option.name in on && !listed.has(option.name))
}

/** What the notice says of options a model cannot take: `FreeU is off: Anima can't take it.` */
export function droppedNotice(dropped: SamplingOption[], options: Options | null, model: string): string {
  const family = options?.modelDefaults?.[model]?.family ?? ''
  const who = family && family !== 'other' ? familyName(family) : t('this model')
  const labels = dropped.map((option) => option.label)
  const named = labels.length > 1 ? t('{0} and {1}', labels.slice(0, -1).join(', '), labels[labels.length - 1]) : labels[0]
  return t('{0} {2|is|are} off: {1} can’t take {2|it|them}.', named, who, labels.length)
}

/** The request without the named options. */
export function without(sampling: SamplingRequest | undefined, names: string[]): SamplingRequest | undefined {
  const kept = Object.fromEntries(Object.entries(sampling ?? {}).filter(([name]) => !names.includes(name)))
  return Object.keys(kept).length ? kept : undefined
}

/** Why the request cannot be made because of its sampling options, in one line; '' when it can.
 * A LoRA in a part stops it under the part (regionsBlock); this catches what came in another way (a recipe, a picture). */
export function samplingBlock(options: Options | null, request: SheetRequest | null): string {
  if (!request?.sampling) return ''
  const clashing = clashingOn(options, request)[0]
  if (clashing) return t('{0}: {1} Turn it off under Sampling options.', clashing.label, clashLine(clashing, request))
  return ''
}

/** A sampling option named by its key or its label, in any case. */
export function optionNamed(all: SamplingOption[], text: string): SamplingOption | undefined {
  const word = text.trim().toLowerCase()
  return all.find((option) => option.name === word || option.label.toLowerCase() === word)
}

/** The number settings of an option, which an axis of one option can vary. */
export const numberSettings = (option: SamplingOption | undefined) => (option?.settings ?? []).filter((setting) => setting.kind === 'number')

/** The lines of an axis's values, without empty ones and without one said twice. */
export function axisLines(values: string): string[] {
  const seen = new Set<string>()
  return values
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !seen.has(line.toLowerCase()) && !!seen.add(line.toLowerCase()))
}

/** The option and setting a sampling axis of one option stands for, with the form's choices or the first ones. */
export function axisChoice(listed: SamplingOption[], option?: string, setting?: string) {
  const chosen = listed.find((entry) => entry.name === option) ?? listed[0]
  const numbers = numberSettings(chosen)
  return { option: chosen, setting: numbers.find((entry) => entry.key === setting) ?? numbers[0] }
}

/** What is wrong with the values of a sampling axis, as the red line under them; '' when nothing.
 * The server holds a number to its limits by itself; the page says so before the sheet is made. */
export function samplingAxisProblem(
  form: { which?: 'one' | 'several'; option?: string; setting?: string; values: string },
  all: SamplingOption[],
  listed: SamplingOption[],
): string {
  const lines = axisLines(form.values)
  if (form.which === 'several') {
    for (const line of lines) {
      if (line === '-') continue
      const found = optionNamed(all, line)
      if (!found) return t('“{0}” is not a sampling option.', line)
      if (!listed.includes(found)) return t('{0} can’t go with this model.', found.label)
    }
    return ''
  }
  const { option, setting } = axisChoice(listed, form.option, form.setting)
  if (!option) return t('This model takes no sampling option.')
  for (const line of lines) {
    const word = line.toLowerCase()
    if (word === 'off' || word === 'on' || word === '-') continue
    if (!setting) return t('{0}: off and on only.', option.label)
    const number = plainNumber(line.replace(',', '.'))
    if (Number.isNaN(number)) return t('“{0}” must be a number, off or on.', line)
    if (setting.whole && !Number.isInteger(number)) return t('“{0}” is not a whole number.', line)
    if (number < (setting.min ?? number) || number > (setting.max ?? number)) return t('{0} is outside {1} to {2}.', line, setting.min, setting.max)
  }
  return ''
}

/** The heading of a sampling axis, as the server names it. */
export function samplingAxisName(form: { which?: 'one' | 'several'; option?: string; setting?: string }, listed: SamplingOption[]): string {
  if (form.which === 'several') return t('Sampling option')
  const { option, setting } = axisChoice(listed, form.option, form.setting)
  if (!option) return t('Sampling option')
  return `${option.label}${setting ? ` ${setting.key.replace(/_/g, ' ')}` : ''}`
}

/** A request's prediction in a line of its settings. */
export const predictionWords = (prediction: string) =>
  prediction === 'vz' ? t('v-pred, zero terminal SNR') : prediction === 'v' ? 'v-pred' : prediction === 'eps' ? 'eps' : ''
