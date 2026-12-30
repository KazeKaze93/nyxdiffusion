import { Switch } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { firstWeight, chipOfTag, loraNameOf, madeFor, weightText } from '@/lib/loras'
import { useStore } from '@/store'
import type { Picture } from '@/types'

const TAG = /<lora:([^:>]+)(?::([^>]*))?>/gi

/** The LoRAs a picture was made with, each once: its chip, and whether its file is here still. */
function lorasOf(picture: Picture, options: ReturnType<typeof useStore.getState>['options']) {
  const here = new Set((options?.loras ?? []).map((name) => name.toLowerCase()))
  const known = loraNameOf(options)
  const seen = new Set<string>()
  return [...String(picture.words ?? picture.params.prompt ?? '').matchAll(TAG)].flatMap(([, name, rest]) => {
    const key = name.trim().toLowerCase()
    if (!key || seen.has(key)) return []
    seen.add(key)
    return [{ chip: chipOfTag(name.trim(), rest), gone: !here.has(known(name.trim()).toLowerCase()) }]
  })
}

/** The switch of Inpaint and Outpaint: the LoRAs of the picture go on in what is drawn anew. Nothing for a picture with none. */
export function PictureLoras({ picture, model = '', checked, onChange }: { picture: Picture; /** Another checkpoint than the picture's own it is drawn with. */ model?: string; checked: boolean; onChange: (on: boolean) => void }) {
  const options = useStore((state) => state.options)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const loras = lorasOf(picture, options)
  if (!loras.length) return null
  const [own, other] = [String(picture.params.model ?? ''), model].map((name) => (name ? madeFor(options, name, checkpoints ?? []).base : ''))
  const unfit = !!model && !!own && !!other && own !== other
  const [here, gone] = [loras.filter((one) => !one.gone), loras.filter((one) => one.gone)]
  return (
    <label className="flex items-start justify-between gap-3">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm">{t('LoRAs of the picture')}</span>
        {here.length > 0 && (
          <span className="break-words text-xs leading-snug text-muted-foreground">
            {here.map(({ chip }) => [chip.name, firstWeight(chip) === null ? '' : weightText(firstWeight(chip)!)].filter(Boolean).join(' ')).join(', ')}
          </span>
        )}
        {unfit && here.length > 0 && <span className="break-words text-xs leading-snug text-warning">{t('Left out: made for {0}, the checkpoint of this repair is {1}.', own, other)}</span>}
        {gone.length > 0 && <span className="break-words text-xs leading-snug text-warning">{t('Not here any more, left out: {0}', gone.map(({ chip }) => chip.name).join(', '))}</span>}
      </span>
      <Switch className="mt-0.5" checked={checked && here.length > 0 && !unfit} disabled={!here.length || unfit} onCheckedChange={onChange} />
    </label>
  )
}
