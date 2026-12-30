import type { SelectItem } from '@/components/ui/controls'
import { t } from '@/lib/i18n'

/** The kinds of axis as they are said on the page: A1111's names where it has them. */
export const KIND_LABELS: Record<string, string> = {
  none: t('Nothing'),
  text: t('Added to the prompt'),
  replace: 'Prompt S/R',
  without: t('Styles left out in turn'),
  emotions: t('Emotions of one character'),
  seed: t('Seed'),
  cfg: 'CFG',
  guidance: 'Distilled CFG',
  steps: t('Steps'),
  sampler: t('Sampler'),
  scheduler: t('Schedule type'),
  model: t('Checkpoint'),
  sampling: t('Sampling option'),
  lora: t('LoRA weight'),
  lora_blocks: t('LoRA blocks'),
}

/** The kinds to choose from. What cannot be chosen yet stays in the list and says why. */
export function kindItems(can: { optional: boolean; categories: { name: string; count: number }[]; styles: number; blocks: boolean; sampling: boolean; guided: boolean }): SelectItem[] {
  const [content, generation, lora] = [t('Prompt'), t('Generation'), 'LoRA']
  const of = (group: string, ...kinds: string[]) => kinds.map((kind) => ({ value: kind, label: KIND_LABELS[kind], group }))
  return [
    ...(can.optional ? [{ value: 'none', label: KIND_LABELS.none }] : []),
    ...of(content, 'text', 'replace', 'emotions'),
    ...(can.categories.length
      ? can.categories.map((entry) => ({ value: `cards:${entry.name}`, label: t('Styles of {0} in turn ({1})', entry.name, entry.count), group: content }))
      : [{ value: 'cards:', label: t('Styles in turn: choose styles first'), disabled: true, group: content }]),
    can.styles > 1
      ? { value: 'without', label: KIND_LABELS.without, group: content }
      : { value: 'without', label: t('Styles left out in turn: choose two or more'), disabled: true, group: content },
    ...of(generation, 'seed', 'cfg', ...(can.guided ? ['guidance'] : []), 'steps', 'sampler', 'scheduler', 'model', ...(can.sampling ? ['sampling'] : [])),
    ...of(lora, 'lora', ...(can.blocks ? ['lora_blocks'] : [])),
  ]
}
