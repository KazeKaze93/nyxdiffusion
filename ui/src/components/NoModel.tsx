import { useState } from 'react'
import { FolderOpen, RotateCw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/** At a station with no model of its kind: where to find one, where to put it, and a new look once
 * it is there. `purpose`: the one of Hugging Face the Catalog opens with. `second`: a set
 * to install stands beside it, and that is the main way. */
export function NoModel({ purpose, folder, second, className }: { purpose: string; folder: 'diffusion_models' | 'checkpoints'; second?: boolean; className?: string }) {
  const [looking, setLooking] = useState(false)
  const look = async () => {
    setLooking(true)
    await useStore.getState().reloadOptions()
    setLooking(false)
  }
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      <Button variant={second ? 'outline' : undefined} onClick={() => useStore.getState().openCatalog('huggingface', purpose)}>{t('Find it in Catalog')}</Button>
      <Button variant="outline" onClick={() => void api.openStorage(folder).catch((error: Error) => useStore.setState({ error: error.message }))}>
        <FolderOpen aria-hidden /> {t('Open folder')}
      </Button>
      <Button variant="outline" busy={looking} onClick={() => void look()}>
        <RotateCw aria-hidden /> {t('Check again')}
      </Button>
    </div>
  )
}
