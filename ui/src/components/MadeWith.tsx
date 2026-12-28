import { useState } from 'react'
import { Copy, SlidersHorizontal } from 'lucide-react'

import { QUIET_LINK } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { copyText } from '@/lib/parameters'
import { cn } from '@/lib/utils'

/** Longer than this, words are folded until asked for. */
const LONG = 160

/** The words a video or a sound was made from: a long text is folded to its first lines. */
export function MadeWords({ words, label, className }: { words: string; label?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const long = words.length > LONG || words.split('\n').length > 3
  return (
    <div className={cn('flex flex-col items-start gap-1 text-xs', className)}>
      {label && <span className="text-muted-foreground">{label}</span>}
      <p className={cn('w-full select-text whitespace-pre-wrap break-words', !label && 'text-muted-foreground', long && !open && 'line-clamp-3')}>{words}</p>
      {long && <button type="button" aria-expanded={open} className={QUIET_LINK} onClick={() => setOpen(!open)}>{open ? t('Show less') : t('Show all')}</button>}
    </div>
  )
}

/** What is done with the settings of a video or a sound, by the names pictures have. `why`: what
 * stands in the way of taking them into the form. */
export function MadeActions({ text, onUse, why = '', row }: { text: () => string; onUse: () => void; why?: string; row: string }) {
  return (
    <>
      <button type="button" className={row} disabled={!!why} title={why || undefined} onClick={onUse}>
        <SlidersHorizontal aria-hidden />{t('Use its prompt and settings')}
      </button>
      <button type="button" className={row} onClick={() => void copyText(text(), t('All metadata copied.'))}>
        <Copy aria-hidden />{t('Copy all metadata')}
      </button>
    </>
  )
}
