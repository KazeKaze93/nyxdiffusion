import { useEffect, useState } from 'react'
import { Minus, Plus } from 'lucide-react'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* How many variants a tool makes (remark 23): one control for every tool, beside its run button,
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

const STEP =
  'flex size-9 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40'

/** `Variants [−] n [+]`: typed numbers count once they are whole and in range; the field shows the count again when it loses focus. */
export function VariantsField({ value, onChange, most = MOST_VARIANTS, disabled, className }: { value: number; onChange: (count: number) => void; most?: number; disabled?: boolean; className?: string }) {
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <div className={cn('flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground', className)} title={t('How many tries to choose from. Each takes as long as one.')}>
      <span>{t('Variants')}</span>
      <div className="flex items-center overflow-hidden rounded-md border border-input">
        <button type="button" aria-label={t('One variant less')} disabled={disabled || value <= 1} onClick={() => onChange(value - 1)} className={STEP}>
          <Minus className="size-3.5" aria-hidden />
        </button>
        <input
          type="number"
          inputMode="numeric"
          aria-label={t('Variants')}
          min={1}
          max={most}
          disabled={disabled}
          value={typed ?? String(value)}
          onChange={(event) => {
            const text = event.target.value
            setTyped(text)
            const parsed = Number(text)
            if (text !== '' && Number.isInteger(parsed) && parsed >= 1 && parsed <= most) onChange(parsed)
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') setTyped(null)
          }}
          className="h-9 w-10 border-x border-input bg-background text-center text-[13px] tabular-nums text-foreground outline-none [appearance:textfield] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60 [&::-webkit-inner-spin-button]:appearance-none"
        />
        <button type="button" aria-label={t('One variant more')} disabled={disabled || value >= most} onClick={() => onChange(value + 1)} className={STEP}>
          <Plus className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  )
}
