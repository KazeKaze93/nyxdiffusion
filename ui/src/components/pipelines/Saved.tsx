import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Pencil, Pin, PinOff, Play, Trash2 } from 'lucide-react'

import { api, type PipelineSteps, type SavedPipeline } from '@/api'
import { Message } from '@/components/Shell'
import { Button, FOCUS, ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { finishHeld, pickedOf, runOf, sameSteps, setSteps, stepsNow, summary, takeSaved, usePipelines, wholeSteps } from '@/lib/pipelines'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Sheet } from '@/types'

const MOST_PINNED = 3
const fail = (error: unknown) => useStore.setState({ error: error instanceof Error ? error.message : String(error), notice: '' })

/** The pinned pipelines beside the button of a batch: one press puts its picked drafts through, and for 5 seconds it can be taken back. */
export function PinnedPipelines({ sheet }: { sheet: Sheet }) {
  const saved = usePipelines((state) => state.saved)
  const run = usePipelines((state) => runOf(state.told, sheet.id))
  const ids = pickedOf(sheet, run).rest.map((picture) => picture.id)
  const going = useRef(false)
  const begin = async (one: SavedPipeline) => {
    if (going.current) return
    going.current = true
    await finishHeld(sheet.id, ids, one.steps, one.name).finally(() => (going.current = false))
  }
  return saved
    .filter((one) => one.pinned)
    .map((one) => (
      <button
        key={one.id}
        type="button"
        data-pinned={one.name}
        disabled={!ids.length || run?.state === 'trial'}
        title={`${one.name}: ${summary(one.steps)}\n${ids.length ? t('Starts at once on the {0} picked {0|picture|pictures} of this batch. It can be taken back for 5 seconds.', ids.length) : t('Pick pictures of this batch first.')}`}
        onClick={() => void begin(one)}
        className={cn(SMALL_OUTLINE, 'shrink')}
      >
        <Play className="size-3 fill-current" aria-hidden />
        <span className="max-w-[110px] truncate">{one.name}</span>
        {ids.length > 0 && <span className="tabular-nums text-muted-foreground">{ids.length}</span>}
      </button>
    ))
}

/** The saved pipelines over the steps: take one, pin it, call it otherwise, delete it, keep what stands here as one more. */
export function PipelineRow() {
  const saved = usePipelines((state) => state.saved)
  const chosen = usePipelines((state) => state.chosen)
  const steps = usePipelines((state) => state.steps) ?? stepsNow()
  const [saving, setSaving] = useState<'new' | 'rename' | null>(null)
  const now = saved.find((one) => one.id === chosen)
  const changed = !!now && !sameSteps(now.steps, steps)
  const ask = async (what: Parameters<typeof api.pipelineDo>[0], asked: object) => {
    try {
      const told = await api.pipelineDo(what, asked)
      takeSaved(told)
      return told
    } catch (error) {
      fail(error)
    }
  }
  const remove = async (one: SavedPipeline) => {
    const told = await ask('delete', { id: one.id })
    if (!told) return
    const notice = t('The pipeline {0} is deleted.', one.name)
    const run = () =>
      void ask('restore', { deleted: told.deleted, at: told.at }).then((back) => {
        if (!back) return
        usePipelines.setState({ chosen: one.id })
        useStore.setState({ notice: '', noticeUndo: null })
      })
    usePipelines.setState({ chosen: '' })
    useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
  }
  return (
    <div role="group" aria-label={t('Pipeline')} className="flex items-center gap-1">
      {saved.length > 0 ? (
        <>
          <span className="mr-0.5 shrink-0 text-xs text-muted-foreground">{t('Pipeline')}</span>
          <Select
            small
            label={t('Pipeline')}
            className="min-w-0 flex-1"
            value={now?.id ?? ''}
            placeholder={t('not saved')}
            items={saved.map((one) => ({ value: one.id, label: one === now && changed ? t('{0} · changed', one.name) : one.name }))}
            onValueChange={(id) => {
              const one = saved.find((entry) => entry.id === id)
              if (one) setSteps(wholeSteps(one.steps), id)
            }}
          />
          {now && (
            <>
              <button type="button" aria-pressed={now.pinned} aria-label={now.pinned ? t('Unpin') : t('Pin to the batches')} title={now.pinned ? t('Unpin') : t('Pin: one press on the next batch')} onClick={() => void ask('pin', { id: now.id, pinned: !now.pinned })} className={cn(ICON_GHOST, now.pinned && 'text-chosen-text')}>
                {now.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
              </button>
              <button type="button" aria-label={t('Rename')} title={t('Rename')} onClick={() => setSaving('rename')} className={ICON_GHOST}>
                <Pencil aria-hidden />
              </button>
              <button type="button" aria-label={t('Delete')} title={t('Delete the pipeline {0}', now.name)} onClick={() => void remove(now)} className={ICON_GHOST}>
                <Trash2 aria-hidden />
              </button>
            </>
          )}
        </>
      ) : (
        <span className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{t('Save these steps under a name to use them on the next batch by one press.')}</span>
      )}
      <button type="button" data-save onClick={() => setSaving('new')} className={cn('ml-0.5 flex h-7 shrink-0 items-center rounded-md border border-dashed border-input px-2 text-xs text-muted-foreground hover:border-foreground/40 hover:bg-accent hover:text-foreground', FOCUS)}>
        {t('Save…')}
      </button>
      {saving && <SaveWindow steps={steps} rename={saving === 'rename' ? now : undefined} onClose={() => setSaving(null)} />}
    </div>
  )
}

/** A name for the steps as they stand, or another one for a saved pipeline. */
function SaveWindow({ steps, rename, onClose }: { steps: PipelineSteps; rename?: SavedPipeline; onClose: () => void }) {
  const saved = usePipelines((state) => state.saved)
  const chosen = usePipelines((state) => state.chosen)
  const [name, setName] = useState(saved.find((one) => one.id === chosen)?.name ?? '')
  const [pin, setPin] = useState(true)
  const [busy, setBusy] = useState(false)
  const clean = name.trim()
  const taken = rename ? undefined : saved.find((one) => one.name.toLowerCase() === clean.toLowerCase())
  const full = saved.filter((one) => one.pinned && one !== taken).length >= MOST_PINNED
  // What was said before is not about this window.
  useEffect(() => useStore.setState({ error: '' }), [])
  const save = async () => {
    if (!clean || busy) return
    setBusy(true)
    try {
      const told = await (rename ? api.pipelineDo('rename', { id: rename.id, name: clean }) : api.pipelineDo('save', { name: clean, steps, pinned: pin && !full }))
      takeSaved(told)
      if (told.saved) {
        usePipelines.setState({ chosen: told.saved })
        useStore.setState({ error: '', notice: pin && !full ? t('“{0}” is pinned: on the next batch it is one press.', clean) : t('“{0}” is saved.', clean), noticeUndo: null })
      }
      onClose()
    } catch (error) {
      fail(error)
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content data-keeps-panels aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[420px] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-card shadow-lg outline-none">
          <form
            className="contents"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <Dialog.Title className="shrink-0 px-4 pb-2 pt-3 text-md font-bold">{rename ? t('Rename the pipeline') : t('Save the pipeline')}</Dialog.Title>
            <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pb-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('Name')}
                <Input autoFocus value={name} maxLength={40} onChange={(event) => setName(event.target.value)} className="text-foreground" />
              </label>
              {!rename && (
                <>
                  <div className="flex flex-col gap-1 text-sm">
                    <span className="text-xs text-muted-foreground">{t('What it holds')}</span>
                    <span className="[overflow-wrap:anywhere]">{summary(steps)}</span>
                    {steps.export.on && steps.export.folder && <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{steps.export.folder}</span>}
                  </div>
                  <p className="text-xs leading-snug text-muted-foreground">{t('A pipeline works on pictures you have picked. The prompt, model and seed stay those of each picture; to keep those, save a recipe.')}</p>
                  <label className={cn('flex items-center gap-2 text-sm', full ? 'text-muted-foreground' : 'cursor-pointer')}>
                    <input type="checkbox" checked={pin && !full} disabled={full} onChange={(event) => setPin(event.target.checked)} />
                    {t('Pin: one press on the next batch')}
                  </label>
                  {full && <p className="text-xs text-muted-foreground">{t('3 of 3 are pinned. Unpin one first.')}</p>}
                  {taken && <p className="text-xs text-warning">{t('“{0}” is there already: saving replaces its steps.', taken.name)}</p>}
                </>
              )}
            </div>
            <div className="relative flex shrink-0 flex-col gap-3 border-t px-4 py-3">
              <Message />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="h-9" onClick={onClose}>{t('Cancel')}</Button>
                <Button type="submit" data-keep className="h-9" disabled={!clean} busy={busy}>{rename ? t('Rename') : taken ? t('Replace') : t('Save')}</Button>
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
