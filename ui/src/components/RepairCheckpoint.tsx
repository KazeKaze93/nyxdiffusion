import { useEffect } from 'react'

import { Labeled } from '@/components/Sheet'
import { Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { modelName } from '@/lib/modelName'
import { useStore } from '@/store'
import type { Options } from '@/types'

/** The checkpoints a spot can be repaired with: not those only ComfyUI's core knows, which draw whole pictures alone. */
const forRepair = (options: Options | null) => (options?.models ?? []).filter((name) => !options?.otherModels?.[name])

/** The checkpoint chosen for a repair; '' where it is the picture's own or is not here any more. */
export const repairModel = (options: Options | null, chosen: string, own: string) => (chosen && chosen !== own && forRepair(options).includes(chosen) ? chosen : '')

/** Which checkpoint goes over the spot: the picture's own, or another one for the repair alone. */
export function RepairCheckpoint({ own, value, onChange, disabled }: { own: string; value: string; onChange: (model: string) => void; disabled?: boolean }) {
  const options = useStore((state) => state.options)
  useEffect(() => {
    // What the picture's LoRAs are made for is told by the index.
    void useStore.getState().readModels('checkpoints').catch(() => undefined)
  }, [])
  const others = forRepair(options).filter((name) => name !== own)
  if (!others.length) return null
  // A picture from elsewhere, or a checkpoint deleted since: the one in use goes over the spot.
  const here = !own || !!options?.models.some((name) => modelName(name).toLowerCase() === modelName(own).toLowerCase())
  const usual = !own ? t('The picture’s own') : here ? t('The picture’s own: {0}', modelName(own)) : t('{0} is not here: {1} instead', modelName(own), modelName(options?.model ?? ''))
  return (
    <Labeled label={t('Checkpoint for this repair')} hint={t('Another checkpoint can draw what the picture’s own is bad at, such as hands. The checkpoint chosen in Generate stays as it is')}>
      {(id) => (
        <Select
          id={id}
          label={t('Checkpoint for this repair')}
          value={value}
          onValueChange={onChange}
          disabled={disabled}
          items={[{ value: '', label: usual }, ...others.map((name) => ({ value: name, label: name }))]}
        />
      )}
    </Labeled>
  )
}
