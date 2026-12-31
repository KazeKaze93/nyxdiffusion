import { useEffect, useId, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/controls'
import { WordsField } from '@/components/WordsField'
import { categoryName } from '@/lib/category'
import { t } from '@/lib/i18n'
import { packName } from '@/lib/packName'
import { useStore } from '@/store'
import type { Card, CardRef } from '@/types'

/* The user's own styles: one pack, my_styles.csv in the styles folder, the only one the page
 * writes to; and packs taken in from a file. */

export const OWN_PACK = 'my_styles.csv'
/** Whether a tile stands for one of the user's own styles too. */
export const isOwn = (card: Card) => (card.copies ?? [card.source]).includes(OWN_PACK)

/** What the window opens with: a new style (from the request, or like another), or an own one to change. */
export interface StyleAsk {
  /** The name of the own style that is changed; none for a new one. */
  name?: string
  title: string
  category: string
  prompt: string
  negative: string
  description: string
}

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

const fail = (error: unknown) => useStore.setState({ error: (error as Error).message })

/** A style of the user's own taken out, with Undo. */
export async function deleteOwn(card: CardRef & { title: string }, changed: () => void) {
  try {
    const gone = await api.deleteOwnStyle(card.name)
    changed()
    const notice = t('Deleted the style {0}.', card.title)
    useStore.setState({ error: '', notice, noticeUndo: { notice, run: () => void api.restoreOwnStyle(gone).then(changed, fail) } })
  } catch (error) {
    fail(error)
  }
}

/** Packs taken in from files, one after another; the last one's name, to be shown. */
export async function addPacks(files: File[], changed: (source: string) => void) {
  const said: string[] = []
  const added: string[] = []
  const bad: string[] = []
  for (const file of files) {
    try {
      const { source, count, already } = await api.addPack(file)
      changed(source)
      said.push(already ? t('This pack is here already: {0}.', packName(source)) : t('Added the pack {0}: {1} {1|style|styles}.', packName(source), count))
      if (!already) added.push(source)
    } catch (error) {
      bad.push(`${file.name}: ${(error as Error).message}`)
    }
  }
  const notice = said.join(' ')
  const run = () => void Promise.all(added.map((source) => api.removePack(source))).catch(fail).then(() => changed(''))
  useStore.setState({ error: bad.join(' '), ...(notice && { notice, noticeUndo: added.length ? { notice, run } : null }) })
}

export function StyleDialog({ ask, categories, onClose, onSaved }: { ask: StyleAsk | null; categories: string[]; onClose: () => void; onSaved: (card: CardRef) => void }) {
  const [form, setForm] = useState<StyleAsk | null>(ask)
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setForm(ask)
    setSaid('')
    setBusy(false)
  }, [ask])
  if (!ask || !form) return null
  const put = (change: Partial<StyleAsk>) => setForm({ ...form, ...change })
  const changed = JSON.stringify(form) !== JSON.stringify(ask)
  const missing = !form.name && !form.title.trim() ? t('Give the style a name.') : !form.name && !form.category.trim() ? t('Give the style a category.') : !form.prompt.trim() && !form.negative.trim() ? t('Write a prompt or a negative prompt for the style.') : ''
  const save = async () => {
    if (missing || busy) return
    setBusy(true)
    try {
      const { card } = await api.saveOwnStyle(form)
      useStore.setState({ error: '', notice: t('Saved the style {0}.', card.title), noticeUndo: null })
      if (form.name) useStore.getState().restyled(card, { prompt: form.prompt, negative: form.negative })
      onSaved({ source: card.source, name: card.name })
      onClose()
    } catch (error) {
      setSaid((error as Error).message)
      setBusy(false)
    }
  }
  const label = 'text-sm font-medium'
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          aria-describedby={undefined}
          // Words written and not saved are not lost by a click beside the window or by Escape.
          onEscapeKeyDown={(event) => changed && event.preventDefault()}
          onInteractOutside={(event) => changed && event.preventDefault()}
          onOpenAutoFocus={(event) => {
            if (!first.current) return
            event.preventDefault()
            first.current.focus()
          }}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
            event.preventDefault()
            void save()
          }}
          className="scroll-thin fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-32px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-base font-semibold">{form.name ? t('Change the style {0}', form.title) : t('New style')}</Dialog.Title>
          {form.name ? (
            <p className="text-xs text-muted-foreground">{t('The name and the category stay: presets, favourites and older pictures find the style by them.')}</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-title`} className={label}>{t('Name')}</label>
                <Input ref={first} id={`${id}-title`} maxLength={100} value={form.title} onChange={(event) => put({ title: event.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-category`} className={label}>{t('Category')}</label>
                <Input id={`${id}-category`} maxLength={100} list={`${id}-known`} placeholder={t('One there is, or a new one')} value={form.category} onChange={(event) => put({ category: event.target.value })} />
                <datalist id={`${id}-known`}>
                  {categories.map((one) => (
                    <option key={one} value={categoryName(one)} />
                  ))}
                </datalist>
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-prompt`} className={label}>{t('Prompt')}</label>
            <WordsField id={`${id}-prompt`} rows={4} className={AREA} value={form.prompt} spellCheck={false} onChange={(prompt) => put({ prompt })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-negative`} className={label}>{t('Negative prompt')}</label>
            <WordsField id={`${id}-negative`} rows={2} className={AREA} value={form.negative} spellCheck={false} onChange={(negative) => put({ negative })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-about`} className={label}>{t('Description')}</label>
            <textarea id={`${id}-about`} rows={2} className={AREA} value={form.description} onChange={(event) => put({ description: event.target.value })} />
          </div>
          {said && <p role="alert" className="text-sm text-destructive">{said}</p>}
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">{missing || t('Kept in the pack {0}', packName(OWN_PACK))}</span>
            <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
            <Button disabled={!!missing || busy} onClick={() => void save()}>{t('Save')}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
