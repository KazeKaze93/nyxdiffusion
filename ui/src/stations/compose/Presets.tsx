import { useEffect, useRef, useState } from 'react'
import { Popover } from 'radix-ui'
import { MoreHorizontal, Upload } from 'lucide-react'

import { api, type CardPreset } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CardRef, TransferLook } from '@/types'

/* Presets of cards, as in Style Grid: a named set of chosen cards, put into the
 * request in one click; no model or settings (that is a recipe). Kept by the server
 * (card-presets.json); a card is (pack, name). Style Grid's presets.json can be read in. */

const NONE: CardRef[] = []

/** Chips shown before "+N more". */
export const PRESET_CHIPS = 8
/** Told when the presets change, so the left list counts them again. */
export const PRESETS_CHANGED = 'nyxd:presets'
const changed = () => window.dispatchEvent(new Event(PRESETS_CHANGED))

/** How many presets there are, null until read; read again when they change. */
export function usePresetCount() {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    const read = () =>
      void api
        .presets()
        .then((answer) => setCount(answer.presets.length))
        .catch(() => undefined)
    read()
    window.addEventListener(PRESETS_CHANGED, read)
    return () => window.removeEventListener(PRESETS_CHANGED, read)
  }, [])
  return count
}

const same = (a: CardRef, b: CardRef) => a.source === b.source && a.name === b.name
const CHIP = 'inline-flex h-[22px] max-w-[180px] items-center truncate rounded border px-1.5 text-2xs'

/** The middle of Compose under Presets. */
export function PresetList() {
  const chosen = useStore((state) => state.request?.cards) ?? NONE
  const [presets, setPresets] = useState<CardPreset[] | null>(null)
  const [saving, setSaving] = useState(false)
  const file = useRef<HTMLInputElement>(null)

  const read = () =>
    api
      .presets()
      .then((answer) => setPresets(answer.presets))
      .catch((error: Error) => useStore.setState({ error: error.message }))
  useEffect(() => {
    void read()
    window.addEventListener(PRESETS_CHANGED, read)
    return () => window.removeEventListener(PRESETS_CHANGED, read)
  }, [])

  const readIn = async (picked: File) => {
    try {
      const given = JSON.parse(await picked.text()) as unknown
      const answer = await api.importPresets(given)
      changed()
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

  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-semibold">{t('Presets')}</h2>
        <Button
          variant="outline"
          className="h-8"
          disabled={!chosen.length}
          title={chosen.length ? undefined : t('Choose styles first: a preset keeps the chosen styles.')}
          onClick={() => setSaving(true)}
        >
          {t('Save the chosen styles as a preset…')}
        </Button>
        <Button variant="ghost" className="h-8" onClick={() => file.current?.click()} title={t('Read the presets of Style Grid in from its presets.json')}>
          <Upload className="size-3.5" aria-hidden />
          {t('Import from Style Grid…')}
        </Button>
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
      {saving && <SaveForm cards={chosen} taken={(presets ?? []).map((one) => one.name)} onDone={() => setSaving(false)} />}
      {presets !== null && presets.length === 0 && !saving && (
        <>
        <p className="text-sm text-muted-foreground">{t('No presets yet. Choose styles, then save them here as a preset to put them all in again with one click.')}</p>
        <FromWebui />
        </>
      )}
      <ul className="flex flex-col gap-2" aria-label={t('Presets')}>
        {(presets ?? []).map((preset) => (
          <PresetRow key={preset.name} preset={preset} taken={(presets ?? []).map((one) => one.name)} />
        ))}
      </ul>
    </div>
  )
}

/** While there are no presets: those of the WebUIs found on this computer, brought over by one button. */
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
      changed()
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
      changed()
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
      className="flex flex-col gap-2 rounded-lg border bg-card p-3"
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

function PresetRow({ preset, taken }: { preset: CardPreset; taken: string[] }) {
  const [all, setAll] = useState(false)
  const [menu, setMenu] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const found = preset.cards.filter((card) => !card.missing)
  const shown = all ? preset.cards : preset.cards.slice(0, PRESET_CHIPS)
  const more = preset.cards.length - shown.length

  const put = () => {
    const state = useStore.getState()
    const request = state.request
    if (!request) return
    const before = request.cards
    const added = found.filter((card) => !before.some((one) => same(one, card))).map(({ source, name }) => ({ source, name }))
    state.setRequest({ cards: [...before, ...added] })
    void api.usePreset(preset.name).then(changed, () => undefined)
    const notice = added.length ? t('Added {0} {0|style|styles} of {1}.', added.length, preset.name) : t('The styles of {0} are chosen already.', preset.name)
    useStore.setState({ notice, noticeUndo: added.length ? { notice, run: () => useStore.getState().setRequest({ cards: before }) } : null })
  }
  const remove = async () => {
    setMenu(false)
    try {
      const gone = await api.deletePreset(preset.name)
      changed()
      const notice = t('Deleted the preset {0}.', preset.name)
      useStore.setState({
        notice,
        noticeUndo: { notice, run: () => void api.savePreset({ name: gone.name, note: gone.note, cards: gone.cards, replace: false }).then(changed, (error: Error) => useStore.setState({ error: error.message })) },
      })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
  }
  const rename = async (to: string) => {
    try {
      await api.renamePreset(preset.name, to)
      setRenaming(null)
      changed()
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
  }

  return (
    <li data-preset={preset.name} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex items-start gap-2">
        {renaming !== null ? (
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              const to = renaming.trim()
              if (to && to !== preset.name && !taken.some((one) => one !== preset.name && one.toLowerCase() === to.toLowerCase())) void rename(to)
            }}
          >
            <Input autoFocus aria-label={t('New name of {0}', preset.name)} maxLength={80} value={renaming} onChange={(event) => setRenaming(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && setRenaming(null)} />
            <Button type="submit" className="h-8">
              {t('Rename')}
            </Button>
          </form>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-md font-semibold">{preset.name}</span>
            {preset.note && <span className="text-xs text-muted-foreground">{preset.note}</span>}
          </div>
        )}
        <Button variant="outline" className="h-8 shrink-0" disabled={!found.length} title={found.length ? undefined : t('No pack here holds its styles now.')} onClick={put}>
          {t('Use it')}
        </Button>
        <Popover.Root open={menu} onOpenChange={setMenu}>
          <Popover.Trigger aria-label={t('More for {0}', preset.name)} className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
            <MoreHorizontal className="size-4" aria-hidden />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={4} className="z-50 flex w-44 flex-col rounded-lg border bg-card p-1.5 shadow-lg outline-none">
              <div role="menu" aria-label={preset.name}>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full rounded px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    setMenu(false)
                    setRenaming(preset.name)
                  }}
                >
                  {t('Rename…')}
                </button>
                <button type="button" role="menuitem" className="flex w-full rounded px-2 py-1.5 text-left text-sm text-destructive outline-none hover:bg-accent focus-visible:bg-accent" onClick={() => void remove()}>
                  {t('Delete')}
                </button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      <div className="flex flex-wrap gap-1">
        {shown.map((card) => (
          <span
            key={`${card.source}\n${card.name}`}
            title={card.missing ? t('No pack here holds {0} now ({1}).', card.name, card.source) : `${card.name} · ${card.source}`}
            className={cn(CHIP, card.missing ? 'border-dashed border-warning text-warning' : 'border-border text-foreground')}
          >
            {card.title}
          </span>
        ))}
        {more > 0 && (
          <button type="button" className={cn(CHIP, 'border-border text-muted-foreground hover:text-foreground')} onClick={() => setAll(true)}>
            {t('+{0} more', more)}
          </button>
        )}
      </div>
    </li>
  )
}
