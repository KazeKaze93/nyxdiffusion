import { useRef, useState } from 'react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { FIELD, Labeled } from '@/components/Sheet'
import { DISABLED, Message } from '@/components/Shell'
import { axisSet } from '@/lib/axes'
import { t } from '@/lib/i18n'
import { MOST_PINNED, pinRecipe, pinsFull, usePinnedRecipes } from '@/lib/pinnedRecipes'
import { cardTitle } from '@/lib/tokens'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { RecipePart } from '@/types'
import { contents } from './contents'

const AREA =
  'block w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none placeholder:text-placeholder focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const NO_STEPS: { name: string }[] = []

/** A recipe of what the form has now, before it is saved: its name, its note and what it holds. */
export function useRecipeDraft() {
  const request = useStore((state) => state.request)
  const finish = useStore((state) => state.finish)
  const axisX = useStore((state) => state.axisX)
  const axisY = useStore((state) => state.axisY)
  const axisZ = useStore((state) => state.axisZ)
  const detail = useStore((state) => state.options?.detail ?? NO_STEPS)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  // What is left out of the recipe; the axes until asked for, as they are another station's.
  const [left, setLeft] = useState<RecipePart[]>(['axes'])
  const saving = useRef(false)
  const hasAxes = [axisX, axisY, axisZ].some(axisSet)
  // The form's request names its cards only; the recipe will hold them whole. Their titles are
  // read off their names, as the packs read them, so both panels say `Neon Night`.
  const now = request
    ? contents({
        request: { ...request, cards: request.cards.map((card) => ({ ...card, title: cardTitle(card.name), category: '', description: '', prompt: '', negative: '' })) },
        finish: finish ?? undefined,
        axes: hasAxes ? { x: axisX, y: axisY, z: axisZ } : undefined,
      }, detail)
    : []
  const parts = now.map((one) => one.part).filter((part) => !left.includes(part))
  const worthIt = !!request && parts.length > 0 && (!!request.prompt.trim() || request.cards.length > 0 || !!request.loras?.length)
  /** The id of the recipe made of it; '' when it was not. A double click is one recipe. */
  const save = async () => {
    if (saving.current) return ''
    saving.current = true
    const id = await useStore.getState().saveRecipe(name.trim() || t('Recipe'), note, parts).finally(() => (saving.current = false))
    if (id) {
      setName('')
      setNote('')
    }
    return id
  }
  return { name, setName, note, setNote, left, setLeft, now, worthIt, save }
}

export function RecipeFields({ draft }: { draft: ReturnType<typeof useRecipeDraft> }) {
  const { name, setName, note, setNote, left, setLeft, now } = draft
  return (
    <>
      <Labeled label={t('Name')}>
        {(id) => (
          <input id={id} className={FIELD} value={name} maxLength={80} placeholder={t('e.g. {0}', t('Park in a coat'))} onChange={(event) => setName(event.target.value)} />
        )}
      </Labeled>
      <Labeled label={t('Note')} hint={t('For whoever opens the recipe: what it is for, what to change')}>
        {(id) => <textarea id={id} rows={2} className={AREA} value={note} maxLength={600} onChange={(event) => setNote(event.target.value)} />}
      </Labeled>
      <fieldset className="flex flex-col gap-2 rounded-[6px] border bg-background p-2.5">
        <legend className="px-1 text-xs text-muted-foreground">{t('What it holds')}</legend>
        {now.map(({ part, label, text }) => (
          <label key={part} className="flex cursor-pointer items-start gap-2 text-xs">
            <input type="checkbox" aria-label={label} className="mt-0.5" checked={!left.includes(part)} onChange={(event) => setLeft(event.target.checked ? left.filter((one) => one !== part) : [...left, part])} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{label}</span>
              <span className="line-clamp-2 break-words text-muted-foreground" title={text}>
                {text}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </>
  )
}

/** The same form as on Recipes, in a window over Generate. */
export function SaveRecipeWindow({ onClose }: { onClose: () => void }) {
  const draft = useRecipeDraft()
  const full = usePinnedRecipes().length >= MOST_PINNED
  const [pin, setPin] = useState(true)
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[420px] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-card shadow-lg outline-none"
        >
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault()
              if (!draft.worthIt) return
              void draft.save().then((id) => {
                if (!id) return
                if (pin) pinRecipe(id, true)
                onClose()
              })
            }}
          >
            <Dialog.Title className="shrink-0 px-4 pb-2 pt-3 text-md font-bold">{t('Save the current settings')}</Dialog.Title>
            <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-3">
              <RecipeFields draft={draft} />
            </div>
            <div className="relative flex shrink-0 flex-col gap-3 border-t px-4 py-3">
              <Message />
              <div className="flex flex-col gap-1">
              <label className={cn('flex items-center gap-2 text-sm', full ? 'text-muted-foreground' : 'cursor-pointer')}>
                <input type="checkbox" checked={pin && !full} disabled={full} onChange={(event) => setPin(event.target.checked)} />
                {t('Pin to Generate')}
              </label>
              {full && <p className="text-xs text-muted-foreground">{pinsFull()}</p>}
              </div>
              <div className="flex items-center justify-end gap-2">
                {!draft.worthIt && <span className="mr-auto text-xs text-muted-foreground">{t('Nothing to save yet: the prompt is empty.')}</span>}
                <Button type="button" variant="outline" className="h-9" onClick={onClose}>{t('Cancel')}</Button>
                <Button type="submit" className={cn('h-9', DISABLED)} disabled={!draft.worthIt}>{t('Save')}</Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
