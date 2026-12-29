import { useMemo, useState } from 'react'

import { Input, Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { LINES } from '@/lib/loras'
import { useStore } from '@/store'

/** In place of a family: write one of one's own. */
const OTHER = '\u0000other'

/** Whether a family says anything of a checkpoint: only SDXL models part into families whose
 * LoRAs do not fit each other. One whose base is not known may be SDXL. */
export const hasFamily = (base: string | undefined) => !base || base === 'SDXL'

/** What the family is for, said under its field: without one, all of the LoRAs are offered. */
export function FamilyWhy({ set }: { set: boolean }) {
  return <p data-family-why className="text-xs leading-snug text-muted-foreground">{set ? t('LoRAs are matched by it. Only SDXL models have one.') : t('Not set: LoRAs of every family are offered. Only SDXL models have one.')}</p>
}

/** The family of a checkpoint, which says what LoRAs fit it: what its files say, the families
 * known and those of the models here, or a name written in. */
export function FamilyChoice({ name, value, fileLine, onChange }: { name: string; value: string; fileLine: string; onChange: (line: string) => void }) {
  const loras = useStore((state) => state.models.loras)
  const lines = useStore((state) => state.options?.checkpointLines)
  const [writing, setWriting] = useState<string | null>(null)
  const known = useMemo(() => {
    const all = new Set([...LINES, ...(loras ?? []).filter((entry) => entry.base !== 'Video').map((entry) => entry.line), ...Object.values(lines ?? {}), value])
    all.delete('')
    all.delete('SDXL')
    return [...all]
  }, [loras, lines, value])
  const label = t('Model family of {0}', name)
  if (writing !== null) {
    const done = () => {
      const line = writing.trim()
      setWriting(null)
      if (line) onChange(line)
    }
    return (
      <Input
        autoFocus
        aria-label={label}
        value={writing}
        maxLength={40}
        placeholder={t('Name of the family')}
        className="h-7 flex-1 text-xs text-foreground"
        onChange={(event) => setWriting(event.target.value)}
        onBlur={done}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            done()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            setWriting(null)
          }
        }}
      />
    )
  }
  return (
    <Select
      small
      label={label}
      title={t('Which LoRAs fit this checkpoint. A LoRA of another family is marked in the list.')}
      className="flex-1 text-foreground"
      value={value}
      onValueChange={(line) => (line === OTHER ? setWriting('') : onChange(line))}
      items={[
        { value: '', label: fileLine ? t('From its files: {0}', fileLine) : t('Not set') },
        { value: 'SDXL', label: t('Plain SDXL') },
        ...known.map((line) => ({ value: line, label: line })),
        { value: OTHER, label: t('Another…') },
      ]}
    />
  )
}
