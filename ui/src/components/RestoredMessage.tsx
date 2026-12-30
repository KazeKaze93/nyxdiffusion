import { X } from 'lucide-react'

import { api } from '@/api'
import { ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { dayOf, HOW_BACK, missing, readRestored, returnPictures, useRestored } from '@/lib/restored'
import { cn } from '@/lib/utils'
import { fail } from '@/store'

/** The button that brings the lost pictures back, and how far it is; in the message and in Storage. */
export function BringBack({ className }: { className?: string }) {
  const told = useRestored((state) => state.told)
  if (told?.state === 'returning') {
    return (
      <span className={cn('flex shrink-0 items-center gap-2', className)}>
        <span role="status" className="text-xs tabular-nums text-muted-foreground">{told.total ? t('Brought back {0} of {1}', told.done, told.total) : t('Looking…')}</span>
        <button type="button" onClick={() => void api.restoredStop().catch(fail)} className={SMALL_OUTLINE}>{t('Stop')}</button>
      </span>
    )
  }
  return <button type="button" onClick={() => void returnPictures()} className={cn(SMALL_OUTLINE, className)}>{t('Bring them back')}</button>
}

/** The library was put back from a copy: it stays until it is closed, however often the page is loaded. */
export function RestoredMessage({ className }: { className: string }) {
  const told = useRestored((state) => state.told)
  if (!told || told.day === null || told.seen) return null
  const working = told.state === 'returning'
  return (
    <div role="status" aria-label={t('The library was put back')} className={cn(className, 'nx-show border-input')}>
      <div className="flex min-w-0 flex-col gap-1">
        <p>
          <span className="font-semibold">{told.day ? t('The file of the library was damaged or gone: the copy of {0} is in its place.', dayOf(told.day)) : t('The file of the library was damaged or gone, and there was no copy of it: a new one was begun.')}</span>{' '}
          {told.day && t('What you picked or changed after that is not in it.')}{' '}
          {told.found > 0 && missing(told)}
        </p>
        {(told.found > 0 || working) && <p className="text-xs text-muted-foreground">{HOW_BACK}</p>}
      </div>
      {(told.found > 0 || working) && <BringBack className="-my-0.5" />}
      {!working && (
        <button type="button" aria-label={t('Close the message')} onClick={readRestored} className={cn(ICON_GHOST, '-my-0.5 size-6 shrink-0 rounded')}>
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  )
}
