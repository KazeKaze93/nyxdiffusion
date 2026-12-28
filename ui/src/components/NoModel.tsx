import { useState } from 'react'
import { RotateCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/** At a station with no model of its kind, beside the set to install, which has the main button and
 * the folder: where to find another, and a new look once it is there. `purpose`: the one of
 * Hugging Face the Catalog opens with. */
export function NoModel({ purpose, className }: { purpose: string; className?: string }) {
  const [looking, setLooking] = useState(false)
  const look = async () => {
    setLooking(true)
    await useStore.getState().reloadOptions()
    setLooking(false)
  }
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      <Button variant="outline" onClick={() => useStore.getState().openCatalog('huggingface', purpose)}>{t('Find it in Catalog')}</Button>
      <Button variant="outline" busy={looking} onClick={() => void look()}>
        <RotateCw aria-hidden /> {t('Check again')}
      </Button>
    </div>
  )
}
