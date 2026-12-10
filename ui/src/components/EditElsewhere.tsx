import { useEffect, useState } from 'react'

import { api } from '@/api'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { t } from '@/lib/i18n'

type Editors = Awaited<ReturnType<typeof api.editors>>

/** What the host says of its editors, asked once per page. */
let asked: Promise<Editors> | null = null

/** `Edit in Photoshop` (the editor chosen last) and the other editors found, for the version
 * on show. From another machine: download it, and drop the saved file back on the picture. */
export function EditElsewhere({ id, row, onDone }: { id: string; row: string; onDone?: () => void }) {
  const [found, setFound] = useState<Editors | null>(null)
  const [others, setOthers] = useState(false)

  useEffect(() => {
    let live = true
    asked ??= api.editors().catch((error) => {
      asked = null
      throw error
    })
    asked.then((made) => live && setFound(made)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [])

  if (!found) return null
  const open = (editor: string) => {
    setOthers(false)
    onDone?.()
    if (asked) asked = asked.then((made) => ({ ...made, chosen: editor }))
    setFound({ ...found, chosen: editor })
    void useStore.getState().editElsewhere(id, editor)
  }

  if (!found.local || !found.editors.length) {
    return (
      <>
        <a href={api.imageUrl(id, 'full')} download onClick={onDone} className={row} title={t('Edit it in any program, then drop the saved file on the picture')}>
          {t('Download it to edit')}</a>
        <p className="px-2 pb-1 text-xs leading-snug text-muted-foreground">{t('Drop the edited file on the picture: it comes back as a new version.')}</p>
      </>
    )
  }
  const chosen = found.editors.find((editor) => editor.id === found.chosen) ?? found.editors[0]
  const rest = found.editors.filter((editor) => editor.id !== chosen.id)
  return (
    <>
      <button
        type="button"
        onClick={() => open(chosen.id)}
        title={t('Save this version into the folder of edits and open it there; each save comes back as a new version. A file dropped on the picture does the same.')}
        className={row}
      >
        {chosen.id === 'system' ? t('Edit in another program') : t('Edit in {0}', chosen.name)}
      </button>
      {rest.length > 0 && (
        <button type="button" aria-expanded={others} onClick={() => setOthers(!others)} className={cn(row, 'h-7 text-xs text-muted-foreground')}>
          {t('Another program…')}</button>
      )}
      {others &&
        rest.map((editor) => (
          <button key={editor.id} type="button" onClick={() => open(editor.id)} className={cn(row, 'pl-5')}>
            {editor.name}
          </button>
        ))}
    </>
  )
}
