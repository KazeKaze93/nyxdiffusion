import { useEffect, useState } from 'react'

import { NumberStepper } from '@/components/ui/number'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* How many variants a tool makes: one control for every tool, beside its run button,
 * a number that can be typed or stepped; 1 the first time, then the tool's last choice. */

/** The most variants any tool makes at once: as many as a sheet holds. */
export const MOST_VARIANTS = 64
const KEY = 'nyxd.variants.'

/** The count a tool last used, 1 when none; kept in this browser for the next time. */
export function useVariants(tool: string, most = MOST_VARIANTS): [number, (count: number) => void] {
  const [count, setCount] = useState(() => readVariants(tool, most))
  useEffect(() => setCount(readVariants(tool, most)), [tool, most])
  const set = (next: number) => {
    const kept = clamp(next, most)
    setCount(kept)
    keepVariants(tool, kept)
  }
  return [count, set]
}

/** Keeps a tool's count for the next time (for tools whose count lives in their own store). */
export function keepVariants(tool: string, count: number) {
  try {
    localStorage.setItem(KEY + tool, String(clamp(count, MOST_VARIANTS)))
  } catch {
    // Nothing kept: the next time starts at 1.
  }
}

export function readVariants(tool: string, most = MOST_VARIANTS): number {
  try {
    const kept = Number(localStorage.getItem(KEY + tool))
    return kept ? clamp(kept, most) : 1
  } catch {
    return 1
  }
}

const clamp = (count: number, most: number) => Math.min(most, Math.max(1, Math.round(count) || 1))

/** `Variants [−] n [+]`. */
export function VariantsField({ value, onChange, most = MOST_VARIANTS, disabled, className }: { value: number; onChange: (count: number) => void; most?: number; disabled?: boolean; className?: string }) {
  return (
    <div className={cn('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', className)} title={t('How many tries to choose from. Each takes as long as one.')}>
      <span>{t('Variants')}</span>
      <NumberStepper whole label={t('Variants')} value={value} min={1} max={most} disabled={disabled} onChange={onChange} className="w-28 text-foreground" />
    </div>
  )
}
