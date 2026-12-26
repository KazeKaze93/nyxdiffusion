import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { ChevronDown, Layers, MoreHorizontal, Plus } from 'lucide-react'
import { create } from 'zustand'

import { api, type CardPreset } from '@/api'
import { Button, FOCUS } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/controls'
import { SearchField } from '@/components/ui/search'
import { holding } from '@/lib/found'
import { storedLanguage, t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CardRef, TransferLook } from '@/types'

/* Presets of cards, as in Style Grid: a named set of chosen cards, put into the
 * request in one click; no model or settings (that is a recipe). Kept by the server
 * (card-presets.json); a card is (pack, name). Style Grid's presets.json can be read in.
 * They are tiles in the middle of Generate and a short list at the prompt. */

const NONE: CardRef[] = []

const usePresets = create<{ presets: CardPreset[] | null }>(() => ({ presets: null }))
let asked = 0
/** Read the presets again: at the start, and after each change. */
async function changed() {
  const mine = ++asked
  try {
    const { presets } = await api.presets()
    if (mine === asked) usePresets.setState({ presets })
  } catch (error) {
    if (mine === asked) useStore.setState({ error: (error as Error).message })
  }
}

/** How many presets there are, null until read. */
export function usePresetCount() {
  useEffect(() => void changed(), [])
  return usePresets((state) => state.presets?.length ?? null)
}

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name
const here = (preset: CardPreset) => preset.cards.filter((card) => !card.missing)
/** All its styles that are here are chosen. */
const isOn = (preset: CardPreset, chosen: CardRef[]) => {
  const found = here(preset)
  return found.length > 0 && found.every((card) => chosen.some((one) => same(one, card)))
}

/** Its styles into the request, or out of it when all of them are there; with Undo. */
function toggle(preset: CardPreset) {
  const state = useStore.getState()
  const before = state.request?.cards
  if (!before) return
  const found = here(preset)
  const say = (notice: string) => useStore.setState({ notice, noticeUndo: { notice, run: () => useStore.getState().setRequest({ cards: before }) } })
  if (isOn(preset, before)) {
    state.setRequest({ cards: before.filter((one) => !found.some((card) => same(card, one))) })
    return say(t('Took out the styles of {0}.', preset.name))
  }
  const added = found.filter((card) => !before.some((one) => same(one, card))).map(({ source, name }) => ({ source, name }))
  state.setRequest({ cards: [...before, ...added] })
  void api.usePreset(preset.name).then(changed, () => undefined)
  say(t('Added {0} {0|style|styles} of {1}.', added.length, preset.name))
}

/** When it was used last, in words. */
function usedOf(preset: CardPreset): string {
  const at = new Date(preset.used)
  if (!preset.used || Number.isNaN(at.getTime())) return t('not used yet')
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((midnight(new Date()) - midnight(at)) / 86_400_000)
  if (days < 2) return new Intl.RelativeTimeFormat(storedLanguage(), { numeric: 'auto' }).format(-Math.max(0, days), 'day')
  return at.toLocaleDateString(storedLanguage(), { day: 'numeric', month: 'long', ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}

/** A picture made with the preset, else the previews of its styles, up to four; else a sign. */
function Shown({ preset, small }: { preset: CardPreset; small?: boolean }) {
  const [failed, setFailed] = useState<string[]>([])
  const made = preset.picture && api.imageUrl(preset.picture, 'thumb')
  const all = made && !failed.includes(made) ? [made] : here(preset).filter((card) => card.picture).map((card) => api.cardPictureUrl(card, card.pv)).filter((url) => !failed.includes(url))
  const some = all.slice(0, small || all.length < 4 ? 1 : 4)
  if (!some.length)
    return (
      <span className="flex size-full items-center justify-center text-faint">
        <Layers className={small ? 'size-4' : 'size-7'} aria-hidden />
      </span>
    )
  return (
    <span className={cn('grid size-full gap-px', some.length > 1 && 'grid-cols-2 grid-rows-2')}>
      {some.map((url) => (
        <img key={url} src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed((was) => [...was, url])} className="size-full min-h-0 min-w-0 object-cover" />
      ))}
    </span>
  )
}

const ORDERS = {
  recent: { label: t('Recent'), by: null },
  name: { label: t('By name'), by: (a: CardPreset, b: CardPreset) => a.name.localeCompare(b.name, storedLanguage()) },
  size: { label: t('Most styles'), by: (a: CardPreset, b: CardPreset) => b.cards.length - a.cards.length },
}
type Order = keyof typeof ORDERS
const wordsOf = (preset: CardPreset) => `${preset.name} ${preset.note} ${preset.cards.map((card) => card.title).join(' ')}`

const ITEM = 'flex w-full items-center rounded px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent disabled:cursor-not-allowed disabled:text-disabled-foreground'
/** The "…" button and its menu. */
function More({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger aria-label={label} title={label} onClick={(event) => event.stopPropagation()} className={cn('flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground', FOCUS)}>
        <MoreHorizontal className="size-4" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} onClick={(event) => event.stopPropagation()} className="z-50 flex w-60 flex-col rounded-lg border bg-card p-1.5 shadow-lg outline-none">
          <div role="menu" aria-label={label}>{children(() => setOpen(false))}</div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The middle of Generate under Presets. */
export function PresetList() {
  const chosen = useStore((state) => state.request?.cards) ?? NONE
  const presets = usePresets((state) => state.presets)
  const [saving, setSaving] = useState(false)
  const [find, setFind] = useState('')
  const [order, setOrder] = useState<Order>('recent')
  const [webui, setWebui] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => void changed(), [])

  const readIn = async (picked: File) => {
    try {
      const given = JSON.parse(await picked.text()) as unknown
      const answer = await api.importPresets(given)
      void changed()
      useStore.setState({
        notice: answer.leftOut
          ? t('Read in {0} {0|preset|presets}. Left out {1} {1|style|styles} that no pack here holds.', answer.added, answer.leftOut)
          : t('Read in {0} {0|preset|presets}.', answer.added),
        noticeUndo: null,
      })
    } catch (error) {
      useStore.setState({ error: error instanceof SyntaxError ? t('This is not a presets.json of Style Grid.') : (error as Error).message })
    }
  }
  const all = presets ?? []
  const names = all.map((one) => one.name)
  const { by } = ORDERS[order]
  const shown = holding(by ? [...all].sort(by) : all, find, wordsOf)

  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">
          {t('Presets')} <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">{presets?.length ?? ''}</span>
        </h2>
        {all.length > 0 && (
          <>
            <SearchField wrapClass="w-64" value={find} onChange={setFind} aria-label={t('Find a preset')} placeholder={t('By name or style')} />
            <Select label={t('Order')} className="w-auto" value={order} onValueChange={(next) => setOrder(next as Order)} items={Object.entries(ORDERS).map(([value, { label }]) => ({ value, label }))} />
          </>
        )}
        <Button
          variant="outline"
          className="ml-auto h-8"
          disabled={!chosen.length}
          title={chosen.length ? t('Keeps the {0} chosen {0|style|styles}.', chosen.length) : t('Choose styles first: a preset keeps the chosen styles.')}
          onClick={() => setSaving(true)}
        >
          <Plus aria-hidden />
          {t('New preset')}
        </Button>
        <More label={t('Bring presets over')}>
          {(close) => (
            <>
              <button type="button" role="menuitem" className={ITEM} title={t('Read the presets of Style Grid in from its presets.json')} onClick={() => (close(), file.current?.click())}>{t('Import from Style Grid…')}</button>
              <button type="button" role="menuitem" className={ITEM} onClick={() => (close(), setWebui(true))}>{t('Find them in a WebUI…')}</button>
            </>
          )}
        </More>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          aria-label={t('presets.json of Style Grid')}
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            event.target.value = ''
            if (picked) void readIn(picked)
          }}
        />
      </div>
      {saving && <SaveForm cards={chosen} taken={names} onDone={() => setSaving(false)} />}
      {presets?.length === 0 && !saving && (
        <p className="text-sm text-muted-foreground">{t('No presets yet. Choose styles, then save them here as a preset to put them all in again with one click.')}</p>
      )}
      {(webui || (presets?.length === 0 && !saving)) && <FromWebui />}
      {all.length > 0 && !shown.length && <p className="text-sm text-muted-foreground">{t('Nothing matches.')}</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3" aria-label={t('Presets')}>
        {shown.map((preset) => (
          <PresetTile key={preset.name} preset={preset} taken={names} chosen={chosen} />
        ))}
      </ul>
    </div>
  )
}

/** Those of the WebUIs found on this computer, brought over by one button. */
function FromWebui() {
  const [looks, setLooks] = useState<TransferLook[] | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void api
      .transfer()
      .then(({ found }) => Promise.all(found.map((folder) => api.transferLook(folder).catch(() => null))))
      .then((all) => live && setLooks(all.filter((one) => one !== null)), () => live && setLooks([]))
    return () => {
      live = false
    }
  }, [])
  if (!looks) return null
  const having = looks.filter((look) => look.presets.new + look.oldPresets.new > 0)
  const take = async () => {
    setBusy(true)
    try {
      let [added, leftOut] = [0, 0]
      for (const look of having) {
        const done = await api.transferTake(look.folder, ['presets', 'oldPresets'])
        added += (done.presets ?? 0) + (done.oldPresets ?? 0)
        leftOut += done.leftOut
      }
      void changed()
      const left = leftOut ? ` ${t('Left out: {0} {0|style|styles} that no pack here holds.', leftOut)}` : ''
      useStore.setState({ notice: t('Read in {0} {0|preset|presets}.', added) + left, noticeUndo: null })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    setBusy(false)
  }
  if (!having.length)
    return (
      <Button variant="outline" className="h-8 self-start" onClick={() => useStore.getState().showSettings('transfer')}>
        {t('Bring them over from a WebUI…')}
      </Button>
    )
  return (
    <section aria-label={t('Presets in the WebUI')} className="flex max-w-xl flex-col items-start gap-3 rounded-lg border bg-card p-3 text-sm">
      {having.map((look) => (
        <div key={look.folder} className="flex w-full flex-col gap-0.5">
          <span className="[overflow-wrap:anywhere]">{look.folder}</span>
          {look.presets.new > 0 && <span className="text-xs text-muted-foreground">{t('{0} {0|preset|presets} in Style Grid', look.presets.new)}</span>}
          {look.oldPresets.new > 0 && <span className="text-xs text-muted-foreground">{t('In its backups only: {0}', look.oldPresets.names.join(', '))}</span>}
        </div>
      ))}
      <Button className="h-8" busy={busy} onClick={() => void take()}>
        {t('Bring over')}
      </Button>
    </section>
  )
}

function SaveForm({ cards, taken, onDone }: { cards: CardRef[]; taken: string[]; onDone: () => void }) {
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const clash = taken.find((one) => one.toLowerCase() === name.trim().toLowerCase())
  const save = async () => {
    setBusy(true)
    try {
      await api.savePreset({ name: name.trim(), note: note.trim(), cards, replace: !!clash })
      void changed()
      useStore.setState({ notice: t('Saved the preset {0}.', name.trim()), noticeUndo: null })
      onDone()
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      aria-label={t('New preset')}
      className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim() && !busy) void save()
      }}
    >
      <span className="text-xs text-muted-foreground">{t('Keeps the {0} chosen {0|style|styles}.', cards.length)}</span>
      <Input autoFocus aria-label={t('The preset\'s name')} maxLength={80} placeholder={t('Its name')} value={name} onChange={(event) => setName(event.target.value)} />
      <Input aria-label={t('A note')} maxLength={500} placeholder={t('A note, if you like')} value={note} onChange={(event) => setNote(event.target.value)} />
      {clash && <p className="text-xs text-muted-foreground">{t('There is a preset called {0} already: saving replaces its styles.', clash)}</p>}
      <div className="flex gap-2">
        <Button type="submit" className="h-8" disabled={!name.trim() || busy}>
          {clash ? t('Replace') : t('Save')}
        </Button>
        <Button type="button" variant="ghost" className="h-8" onClick={onDone}>
          {t('Cancel')}
        </Button>
      </div>
    </form>
  )
}

function PresetTile({ preset, taken, chosen }: { preset: CardPreset; taken: string[]; chosen: CardRef[] }) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const found = here(preset)
  const lost = preset.cards.filter((card) => card.missing)
  const on = isOn(preset, chosen)
  const fail = (error: Error) => useStore.setState({ error: error.message })
  const remove = async () => {
    try {
      const gone = await api.deletePreset(preset.name)
      void changed()
      const notice = t('Deleted the preset {0}.', preset.name)
      useStore.setState({ notice, noticeUndo: { notice, run: () => void api.savePreset({ name: gone.name, note: gone.note, cards: gone.cards, replace: false }).then(changed, fail) } })
    } catch (error) {
      fail(error as Error)
    }
  }
  const renew = async () => {
    const cards = preset.cards.map(({ source, name }) => ({ source, name }))
    try {
      await api.savePreset({ name: preset.name, note: preset.note, cards: chosen, replace: true })
      void changed()
      const notice = t('{0} now holds the chosen styles.', preset.name)
      // One with a style no pack holds cannot be saved again as it was.
      useStore.setState({ notice, noticeUndo: lost.length ? null : { notice, run: () => void api.savePreset({ name: preset.name, note: preset.note, cards, replace: true }).then(changed, fail) } })
    } catch (error) {
      fail(error as Error)
    }
  }
  const rename = async (to: string) => {
    try {
      await api.renamePreset(preset.name, to)
      setRenaming(null)
      void changed()
    } catch (error) {
      fail(error as Error)
    }
  }
  const titles = preset.cards.map((card) => card.title).join(', ')
  return (
    <li data-preset={preset.name} className={cn('group relative flex min-w-0 flex-col overflow-hidden rounded-panel border bg-raised shadow-elevation-1', on ? 'border-chosen shadow-[inset_0_0_0_1px_hsl(var(--chosen))]' : found.length > 0 && 'hover:border-foreground/40 hover:bg-accent')}>
      {/* The whole tile is the button; the "…" and the new name lie over it. */}
      <button
        type="button"
        aria-pressed={on}
        aria-label={preset.name}
        title={!found.length ? t('No pack here holds its styles now.') : on ? t('Take its styles out of the prompt') : t('Put its styles into the prompt')}
        disabled={!found.length}
        onClick={() => toggle(preset)}
        className={cn('absolute inset-0 z-[1] rounded-panel disabled:cursor-not-allowed', FOCUS)}
      />
      <div className="relative aspect-[7/5] w-full shrink-0 overflow-hidden bg-secondary">
        <Shown preset={preset} />
        {on && <span className="absolute right-1.5 top-1.5 rounded bg-chosen px-1.5 py-0.5 text-2xs font-semibold text-chosen-foreground">{t('in the prompt')}</span>}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
        <div className="flex min-h-7 items-center gap-1">
          {renaming !== null ? (
            <form
              className="relative z-[2] flex min-w-0 flex-1 gap-1"
              onSubmit={(event) => {
                event.preventDefault()
                const to = renaming.trim()
                if (to && to !== preset.name && !taken.some((one) => one !== preset.name && one.toLowerCase() === to.toLowerCase())) void rename(to)
              }}
            >
              <Input autoFocus aria-label={t('New name of {0}', preset.name)} maxLength={80} value={renaming} onChange={(event) => setRenaming(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && setRenaming(null)} className="h-7" />
              <Button type="submit" size="sm">{t('Rename')}</Button>
            </form>
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={preset.name}>{preset.name}</span>
          )}
          <span className="relative z-[2] -mr-1.5">
            <More label={t('More for {0}', preset.name)}>
              {(close) => (
                <>
                  <button type="button" role="menuitem" className={ITEM} onClick={() => (close(), setRenaming(preset.name))}>{t('Rename…')}</button>
                  <button type="button" role="menuitem" className={ITEM} disabled={!chosen.length} onClick={() => (close(), void renew())}>{t('Save the chosen styles into it')}</button>
                  <button type="button" role="menuitem" className={cn(ITEM, 'text-destructive')} onClick={() => (close(), void remove())}>{t('Delete')}</button>
                </>
              )}
            </More>
          </span>
        </div>
        <span className="truncate text-2xs text-muted-foreground">{t('{0} {0|style|styles}', preset.cards.length)} · {usedOf(preset)}</span>
        {preset.note && <span className="truncate text-2xs text-muted-foreground" title={preset.note}>{preset.note}</span>}
        {lost.length > 0 ? (
          <span className="relative z-[2] truncate text-2xs text-warning" title={t('No pack here holds: {0}', lost.map((card) => `${card.title} (${card.source})`).join(', '))}>{t('{0} of {1} not found in the packs', lost.length, preset.cards.length)}</span>
        ) : (
          <span className="truncate text-2xs text-muted-foreground" title={titles}>{titles}</span>
        )}
      </div>
    </li>
  )
}

/** `Presets` at the prompt: the same sets in a short list, without leaving what is on the page.
 * `onAll`: show them as tiles. */
export function PresetMenu({ onAll }: { onAll: () => void }) {
  const chosen = useStore((state) => state.request?.cards) ?? NONE
  const presets = usePresets((state) => state.presets)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [find, setFind] = useState('')
  const shown = holding(presets ?? [], find, wordsOf)
  const row = cn('flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:cursor-not-allowed disabled:text-disabled-foreground', FOCUS)
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) return
        setFind('')
        setSaving(false)
        void changed()
      }}
    >
      <Popover.Trigger className={cn('flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground', FOCUS)}>
        {t('Presets')}
        <ChevronDown className="size-3" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} aria-label={t('Presets')} className="z-50 flex w-80 flex-col gap-1.5 rounded-lg border bg-popover p-2 text-popover-foreground shadow-elevation-3 outline-none">
          {saving ? (
            <SaveForm cards={chosen} taken={(presets ?? []).map((one) => one.name)} onDone={() => setSaving(false)} />
          ) : (
            <>
              {(presets?.length ?? 0) > 5 && <SearchField autoFocus value={find} onChange={setFind} aria-label={t('Find a preset')} placeholder={t('Find a preset')} />}
              {presets?.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('No presets yet.')}</p>}
              {!!presets?.length && !shown.length && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('Nothing matches.')}</p>}
              <ul aria-label={t('Presets')} className="scroll-thin flex max-h-[min(360px,50vh)] flex-col overflow-y-auto">
                {shown.map((preset) => {
                  const on = isOn(preset, chosen)
                  const count = here(preset).length
                  return (
                    <li key={preset.name}>
                      <button type="button" aria-label={preset.name} aria-pressed={on} disabled={!count} title={preset.cards.map((card) => card.title).join(', ')} onClick={() => toggle(preset)} className={row}>
                        <span className="size-9 shrink-0 overflow-hidden rounded bg-secondary"><Shown preset={preset} small /></span>
                        <span className="min-w-0 flex-1 truncate font-medium">{preset.name}</span>
                        <span className={cn('shrink-0 text-xs tabular-nums', on ? 'text-chosen-text' : 'text-muted-foreground')}>{on ? t('in the prompt') : count}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <hr />
              <button type="button" className={row} disabled={!chosen.length} title={chosen.length ? undefined : t('Choose styles first: a preset keeps the chosen styles.')} onClick={() => setSaving(true)}>{t('Save the chosen styles…')}</button>
              <button type="button" className={row} onClick={() => (setOpen(false), onAll())}>{t('All presets')}</button>
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
