import { useState } from 'react'
import { Trash2 } from 'lucide-react'

import { FOCUS } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/** Deleting a reference image, in the corner of its tile wherever it is shown: always in sight,
 * and asked once more before the file goes. */
export function DeleteReference({ id, name }: { id: string; name?: string }) {
  const [sure, setSure] = useState(false)
  if (sure)
    return (
      <button
        type="button"
        autoFocus
        onClick={() => {
          setSure(false)
          void useStore.getState().deleteReference(id)
        }}
        onBlur={() => setSure(false)}
        className={cn('absolute right-1.5 top-1.5 rounded bg-destructive px-1.5 py-1 text-2xs text-destructive-foreground', FOCUS)}
      >
        {t('Delete permanently')}</button>
    )
  return (
    <button
      type="button"
      aria-label={t('Delete {0}', name || t('the reference picture'))}
      title={t('Delete this reference image')}
      onClick={() => setSure(true)}
      className={cn('absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded bg-overlay/70 text-on-overlay hover:bg-destructive hover:text-destructive-foreground', FOCUS)}
    >
      <Trash2 className="size-3.5" aria-hidden />
    </button>
  )
}
