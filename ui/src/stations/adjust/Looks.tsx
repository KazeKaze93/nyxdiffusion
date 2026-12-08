import { Check, ChevronDown } from 'lucide-react'
import { Dialog, Popover } from 'radix-ui'
import { useEffect, useState } from 'react'

import { api } from '@/api'
import { DISABLED } from '@/components/Shell'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Look } from '@/types'

import { LINK } from './controls'
import { changes, empty, fromWire, MAX_PARTS, same, wire, type Stack } from './stack'
import { useAdjust } from './store'

/* Looks (handoff 18 §4.6): a grade saved under a name, put on another picture or on every
 * picture in work. Brush parts are never in a look: their mask is of one picture. */

const MENU_ITEM =
  'flex h-7 w-full items-center gap-2 rounded px-2.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50'
const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const brushesOf = (stack: Stack) => stack.parts.filter((part) => part.mask.kind === 'brush')

/** Put a look on the picture open: every section and the parts but brush ones; one undo step. */
function choose(look: Look | null) {
  const state = useAdjust.getState()
  const brushes = brushesOf(state.stack)
  const given = look ? fromWire(look.stack) : empty()
  const next: Stack = { ...given, parts: [...brushes, ...given.parts.filter((part) => part.mask.kind !== 'brush')].slice(0, MAX_PARTS) }
  state.apply(next)
  state.setLook(look ? { name: look.name, stack: next } : null)
}

/** Watch a job of putting a look on every picture; when it ends, say so with Undo. */
function watchEvery(jobId: string, name: string) {
  const stop = useStore.subscribe((state) => {
    const job = state.jobs.find((entry) => entry.id === jobId)
    if (!job || job.state === 'waiting' || job.state === 'running') return
    stop()
    if (job.state !== 'done') return
    const count = job.pictures.length
    const notice = `The look ${name} is on ${count} ${count === 1 ? 'picture' : 'pictures'}.`
    const run = async () => {
      try {
        const { taken, left, tray } = await api.adjustTakeBack(jobId)
        const back = `Taken back from ${taken} ${taken === 1 ? 'picture' : 'pictures'}.${left ? ` ${left} were changed since and are left.` : ''}`
        useStore.setState({ tray, error: '', notice: back, noticeUndo: null })
      } catch (error) {
        useStore.setState({ error: said(error) })
      }
    }
    useStore.setState({ error: '', notice, noticeUndo: { notice, run: () => void run() } })
  })
}

function SaveDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const looks = useAdjust((state) => state.looks)
  const look = useAdjust((state) => state.look)
  const stack = useAdjust((state) => state.stack)
  const [name, setName] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState('')
  useEffect(() => {
    if (!open) return
    setName(look?.name ?? '')
    setAsking(false)
    setRefused('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const clean = name.trim()
  const taken = looks.find((entry) => entry.name.toLowerCase() === clean.toLowerCase())
  const brushes = brushesOf(stack)
  const save = async () => {
    if (!clean) return
    if (taken && !asking) return setAsking(true)
    setBusy(true)
    try {
      const { looks: kept } = await api.lookSave(clean, wire(stack))
      const state = useAdjust.getState()
      state.setLooks(kept)
      state.setLook({ name: kept.find((entry) => entry.name.toLowerCase() === clean.toLowerCase())?.name ?? clean, stack: state.stack })
      useStore.setState({ error: '', notice: `Saved the look “${clean}”.`, noticeUndo: null })
      onClose()
    } catch (error) {
      setRefused(said(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">Save as a look</Dialog.Title>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Name
            <input
              autoFocus
              className={cn(FIELD, 'text-foreground')}
              maxLength={40}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setAsking(false)
              }}
              onKeyDown={(event) => event.key === 'Enter' && void save()}
            />
          </label>
          {brushes.length > 0 && (
            <p className="text-[11px] leading-snug text-muted-foreground">
              Left out: {brushes.map((part) => part.name).join(', ')}. A painted part belongs to this picture only.
            </p>
          )}
          {asking && taken && <p className="text-xs">Replace the look “{taken.name}”?</p>}
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" className={DISABLED} disabled={!clean || busy} onClick={() => void save()}>
              {asking ? 'Replace' : 'Save'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function RenameDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const [to, setTo] = useState('')
  const [refused, setRefused] = useState('')
  useEffect(() => {
    setTo(name ?? '')
    setRefused('')
  }, [name])
  const rename = async () => {
    if (!name || !to.trim() || to.trim() === name) return onClose()
    try {
      const { looks } = await api.lookRename(name, to.trim())
      const state = useAdjust.getState()
      state.setLooks(looks)
      if (state.look?.name === name) state.setLook({ ...state.look, name: to.trim() })
      onClose()
    } catch (error) {
      setRefused(said(error))
    }
  }
  return (
    <Dialog.Root open={name !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">Rename the look “{name}”</Dialog.Title>
          <input autoFocus aria-label="New name" className={FIELD} maxLength={40} value={to} onChange={(event) => setTo(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void rename()} />
          {refused && <p className="text-xs text-destructive">{refused}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" className={DISABLED} disabled={!to.trim()} onClick={() => void rename()}>
              Rename
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function EveryDialog({ look, onClose }: { look: Look | null; onClose: () => void }) {
  const tray = useStore((state) => state.tray)
  const [busy, setBusy] = useState(false)
  const pictures = tray.filter((picture) => !picture.params.page)
  const lettered = pictures.filter((picture) => picture.last === 'lettered').length
  const count = pictures.length
  const go = async () => {
    if (!look) return
    setBusy(true)
    try {
      const { job } = await api.adjustEvery({ name: look.name, stack: look.stack })
      useStore.getState().track(job)
      watchEvery(job.id, look.name)
      onClose()
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root open={look !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex w-[520px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">Put “{look?.name}” on every picture in work</Dialog.Title>
          <div className="scroll-thin flex max-h-[40vh] flex-wrap gap-2 overflow-y-auto">
            {pictures.map((picture) => (
              <img key={picture.id} src={api.imageUrl(picture.clean || picture.id, 'thumb')} alt="" className="h-[72px] w-14 rounded object-cover" />
            ))}
          </div>
          <p className="text-xs leading-snug text-muted-foreground">
            {count} {count === 1 ? 'picture gets' : 'pictures get'} a new version with this look. A picture adjusted before is adjusted again from what it was before, not on top.
            {lettered > 0 && ` Lettered pictures are adjusted without their lettering (${lettered} of these).`}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" className={DISABLED} disabled={!count || busy} onClick={() => void go()}>
              Put it on {count} {count === 1 ? 'picture' : 'pictures'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The Look row at the top of the panel. */
export function LookRow() {
  const looks = useAdjust((state) => state.looks)
  const look = useAdjust((state) => state.look)
  const stack = useAdjust((state) => state.stack)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [every, setEvery] = useState<Look | null>(null)

  useEffect(() => {
    api
      .looks()
      .then(({ looks: found }) => useAdjust.getState().setLooks(found))
      .catch((error) => useStore.setState({ error: said(error) }))
  }, [])

  const inUse = look ? looks.find((entry) => entry.name === look.name) : undefined
  const changed = !!look && !same(look.stack, stack)
  const shown = look ? (changed ? `${look.name} · changed` : look.name) : 'None'

  const remove = async (name: string) => {
    try {
      const { looks: left, deleted } = await api.lookDelete(name)
      const state = useAdjust.getState()
      state.setLooks(left)
      if (state.look?.name === name) state.setLook(null)
      const notice = `The look ${name} is deleted.`
      const run = async () => {
        try {
          const { looks: back } = await api.lookRestore(deleted)
          useAdjust.getState().setLooks(back)
          useStore.setState({ notice: '', noticeUndo: null })
        } catch (error) {
          useStore.setState({ error: said(error) })
        }
      }
      useStore.setState({ error: '', notice, noticeUndo: { notice, run: () => void run() } })
    } catch (error) {
      useStore.setState({ error: said(error) })
    }
  }
  // The menu closes first; a dialog opened from it comes a moment later, so that the menu's
  // closing does not take the focus back from the dialog's field.
  const act = (what: () => void) => () => {
    setOpen(false)
    window.setTimeout(what, 0)
  }

  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 text-xs text-muted-foreground">Look</span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex h-[30px] min-w-0 flex-1 items-center justify-between gap-1 rounded-md border border-input bg-background pl-2.5 pr-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <span className={cn('truncate', !look && 'text-muted-foreground')}>{shown}</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="scroll-thin z-50 flex max-h-[60vh] w-[300px] flex-col gap-0.5 overflow-y-auto rounded-lg border bg-card p-1.5 shadow-lg outline-none"
          >
            <button type="button" className={MENU_ITEM} onClick={act(() => choose(null))}>
              <span className="w-3.5">{!look && <Check className="size-3.5" aria-hidden />}</span>
              None
            </button>
            {looks.map((entry) => (
              <button key={entry.name} type="button" className={MENU_ITEM} onClick={act(() => choose(entry))}>
                <span className="w-3.5">{look?.name === entry.name && <Check className="size-3.5" aria-hidden />}</span>
                <span className="truncate">{entry.name}</span>
              </button>
            ))}
            {inUse && (
              <>
                <div className="my-1 h-px bg-border" />
                <button type="button" className={MENU_ITEM} onClick={act(() => setRenaming(inUse.name))}>
                  <span className="truncate">Rename “{inUse.name}”…</span>
                </button>
                <button type="button" className={MENU_ITEM} onClick={act(() => void remove(inUse.name))}>
                  <span className="truncate">Delete “{inUse.name}”</span>
                </button>
                <button type="button" className={MENU_ITEM} onClick={act(() => setEvery(inUse))}>
                  <span className="truncate">Put “{inUse.name}” on every picture in work…</span>
                </button>
              </>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button type="button" className={cn(LINK, 'shrink-0')} disabled={!changes(stack)} onClick={() => setSaving(true)}>
        Save as a look…
      </button>
      <SaveDialog open={saving} onClose={() => setSaving(false)} />
      <RenameDialog name={renaming} onClose={() => setRenaming(null)} />
      <EveryDialog look={every} onClose={() => setEvery(null)} />
    </div>
  )
}
