import { X } from 'lucide-react'
import { create } from 'zustand'

import { api } from '@/api'
import { ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

/* Where every draft is kept: the one offer to clear the old ones, once they take a noticeable share of the disk
 * (app/server/src/storage.rs, answer_room). Any answer ends it for good. */

export const useRoom = create<{ drafts: number; bytes: number }>(() => ({ drafts: 0, bytes: 0 }))

const LOOK_MS = 3_600_000

/** At the start of the page and once an hour: some leave the program open for days. */
export function followRoom() {
  const look = () => void api.room().then(({ ask, drafts = 0, bytes = 0 }) => useRoom.setState(ask ? { drafts, bytes } : { drafts: 0, bytes: 0 }), () => undefined)
  look()
  const timer = window.setInterval(look, LOOK_MS)
  return () => window.clearInterval(timer)
}

function answer() {
  useRoom.setState({ drafts: 0, bytes: 0 })
  void api.roomSeen().catch(() => undefined)
}

export function RoomMessage({ className }: { className: string }) {
  const { drafts, bytes } = useRoom()
  if (!drafts) return null
  return (
    <div role="status" aria-label={t('Old drafts')} className={cn(className, 'nx-show border-input')}>
      <p className="min-w-0">{t('Old drafts you did not pick take {0}. You can keep those of the newest batches alone.', fileSize(bytes))}</p>
      <button type="button" onClick={() => { answer(); useStore.getState().showSettings('storage') }} className={cn(SMALL_OUTLINE, '-my-0.5')}>{t('Open Storage')}</button>
      <button type="button" aria-label={t('Close the message')} onClick={answer} className={cn(ICON_GHOST, '-my-0.5 size-6 shrink-0 rounded')}>
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  )
}
