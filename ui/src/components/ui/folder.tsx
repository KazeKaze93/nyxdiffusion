import { useState } from 'react'
import { Folder, FolderOpen } from 'lucide-react'

import { Button, ICON_GHOST } from '@/components/ui/button'
import { askFolder, noFolders, openFolder } from '@/lib/saving'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/** A folder of this computer: its path as text and the button that opens the system's own
 * window. No path is typed anywhere on the page; every place that needs a folder has this. */
export function FolderField({ label, value, onChange, empty, hint, busy, className }: {
  label: string
  value: string
  onChange: (folder: string) => void
  /** What stands there while none is chosen. */
  empty?: string
  hint?: string
  busy?: boolean
  className?: string
}) {
  const [asking, setAsking] = useState(false)
  const why = noFolders()
  const ask = async () => {
    setAsking(true)
    try {
      const chosen = await askFolder(value)
      if (chosen) onChange(chosen)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setAsking(false)
    }
  }
  return (
    <div role="group" aria-label={label} data-folder-field className={cn('flex min-w-0 flex-col gap-1 text-xs text-muted-foreground', className)}>
      {label}
      <div className="flex min-w-0 items-center gap-2">
        {/* The end of a path tells folders apart: a long one is cut at its start. */}
        <span title={value || undefined} data-folder={value} className={cn('min-w-0 flex-1 truncate rounded-md bg-secondary px-2 py-1.5 text-sm leading-5', value ? 'text-foreground [direction:rtl] text-left' : 'text-muted-foreground')}>
          {value ? <bdi>{value}</bdi> : (empty ?? t('Not chosen'))}
        </span>
        <Button type="button" variant="outline" className="h-8" disabled={!!why || asking} busy={busy} title={why || undefined} onClick={() => void ask()}>
          <Folder aria-hidden />
          {t('Choose folder…')}
        </Button>
        {value && !why && (
          <button type="button" className={ICON_GHOST} aria-label={t('Open the folder')} title={t('Open the folder')} onClick={() => openFolder(value)}>
            <FolderOpen aria-hidden />
          </button>
        )}
      </div>
      {(why || hint) && <span className="text-2xs leading-snug">{why || hint}</span>}
    </div>
  )
}
