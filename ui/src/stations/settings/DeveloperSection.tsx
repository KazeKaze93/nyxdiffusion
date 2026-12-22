import { useState } from 'react'

import { SwitchField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { DEBUG_KEY } from '@/stations/letter/store'

/** What only someone looking for a fault needs. */
export function DeveloperSection() {
  const [pages, setPages] = useState(() => window.localStorage.getItem(DEBUG_KEY) === '1')
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('Developer')}</h3>
      <SwitchField
        label={t('Write debug files of comic pages')}
        checked={pages}
        onChange={(on) => {
          setPages(on)
          if (on) window.localStorage.setItem(DEBUG_KEY, '1')
          else window.localStorage.removeItem(DEBUG_KEY)
        }}
      />
      <p className="text-xs text-muted-foreground">{t('Saving a page also writes its grid, the crops of its pictures and report.json into the _debug folder of the comic.')}</p>
    </section>
  )
}
