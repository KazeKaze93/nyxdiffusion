import { useEffect } from 'react'

import { KitInstall } from '@/components/KitInstall'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'

/** Settings, Optional models: every set a tool can use, what is here and what is not. */
export function ModelsSection() {
  const kits = useStore((state) => state.kits)
  const failed = useStore((state) => state.kitsError)
  useEffect(() => void useStore.getState().readKits(), [])
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-base font-semibold">{t('Optional models')}</h2>
      <p className="pb-2 text-sm text-muted-foreground">{t('Some tools need a model of their own. Install the ones you want; the tool works at once, without a restart.')}</p>
      {!kits && failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
      <div className="flex flex-col divide-y">
        {kits?.map((kit) => <KitInstall key={kit.id} id={kit.id} className="py-4" />)}
      </div>
    </div>
  )
}
