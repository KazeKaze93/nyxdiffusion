import * as Popover from '@radix-ui/react-popover'
import { Code, Ellipsis, FolderOpen, Plus, Puzzle, RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Answered, api } from '@/api'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { EmptyState } from '@/components/ui/empty'
import { useStore } from '@/store'
import type { Addon } from '@/types'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const asksTrust = (error: unknown) => error instanceof Answered && error.body.trust === true
/** What is asked before the code of an add-on runs. A station's page is held in its frame; any other code is not. */
const codeWords = ({ sampling, adjust, fix, stations }: Addon['contents']) =>
  stations && !sampling && !adjust && !fix
    ? t('It brings pages of its own, shown in a closed frame: they get only what each one’s menu lists, such as the pictures you picked and their prompts. Go on only if you trust whoever made it.')
    : t('It runs its own code in the engine, with the same rights as you: it can read and change your files, read the saved keys of Civitai and Hugging Face, and use the network. Go on only if you trust whoever made it.')
/** Where making one is described. */
const GUIDE = 'https://github.com/KazeKaze93/nyxdiffusion/blob/main/docs/ADDONS.md'
/** Options came or went with an add-on: the sampling panel reads them anew. */
const reread = () => void useStore.getState().reloadOptions()

/** What is plain resources in an add-on, in a few words: "3 packs (412 styles) · 2 fonts". */
function resources(contents: Addon['contents']) {
  const { packs, cards = 0, luts, fonts, looks, recipes, mockups, themes, setups, locales } = contents
  return [
    packs ? `${t('{0} {0|pack|packs}', packs)} (${t('{0} {0|style|styles}', cards)})` : '',
    luts ? t('{0} {0|LUT|LUTs}', luts) : '',
    fonts ? t('{0} {0|font|fonts}', fonts) : '',
    looks ? t('{0} {0|look|looks}', looks) : '',
    recipes ? t('{0} {0|recipe|recipes}', recipes) : '',
    mockups ? t('{0} {0|mock-up template|mock-up templates}', mockups) : '',
    themes ? t('{0} {0|theme|themes}', themes) : '',
    setups ? t('{0} {0|layout|layouts}', setups) : '',
    locales ? t('{0} {0|translation|translations}', locales) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** What of an add-on is a tool: these may run code of its own. */
function tools({ sampling, adjust, fix, stations }: Addon['contents']) {
  return [
    sampling ? t('{0} {0|sampling option|sampling options}', sampling) : '',
    adjust ? t('{0} {0|step of Adjust|steps of Adjust}', adjust) : '',
    fix ? t('{0} {0|Fix tool|Fix tools}', fix) : '',
    stations ? t('{0} {0|station|stations}', stations) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
const holds = (contents: Addon['contents']) => [resources(contents), tools(contents)].filter(Boolean).join(' · ')

/** Whether a version is lower than another, by their numbers; not said of versions without any. */
function lower(one: string, other: string) {
  const numbers = (version: string) => /^v?(\d+(?:\.\d+)*)/i.exec(version.trim())?.[1].split('.').map(Number)
  const [a, b] = [numbers(one), numbers(other)]
  if (!a || !b) return false
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) < (b[at] ?? 0)
  return false
}
/** What to know before an add-on takes the place of the one with its ID. */
function replacing(addon: Addon, former: { name: string; version: string; author: string } | null) {
  if (!former) return []
  const plain = (text: string) => text.trim().toLowerCase()
  return [
    plain(addon.author) !== plain(former.author)
      ? t('It takes the place of “{0}”, which has the same ID and another author: {1} there, {2} here. Go on only if you expected that.', former.name, former.author || t('not named'), addon.author || t('not named'))
      : plain(addon.name) !== plain(former.name)
        ? t('It takes the place of “{0}”, which has the same ID.', former.name)
        : '',
    lower(addon.version, former.version) ? t('It is older than the one installed: {0} here, {1} there.', addon.version, former.version) : '',
  ].filter(Boolean)
}
/** What is said of an update: that it is in, whether it is on, and where the version before it is. */
const updated = (addon: Addon, on: boolean, former: 'bin' | 'kept') =>
  [
    on ? t('Updated “{0}” to {1}.', addon.name, addon.version) : t('Updated “{0}” to {1}. It is still off.', addon.name, addon.version),
    former === 'bin' ? t('The version before it is in the Recycle Bin.') : t('The version before it is kept in the add-ons folder, in “former versions”.'),
  ].join(' ')
/** Said after an add-on was switched on or added (`added`: the words for it): that it is, or that it does not work. */
const tellOn = (addons: Addon[], id: string, name: string, added = '') => {
  const failed = addons.find((one) => one.id === id)?.failed
  if (failed) useStore.setState({ error: t('“{0}” is not working. The reason is in its row.', name), ...(added && { notice: '' }) })
  else useStore.setState({ error: '', ...(added && { notice: added }) })
}

const MENU_ROW = 'flex h-8 w-full items-center rounded-sm px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent'

function AddonRow({ addon, onChange }: { addon: Addon; onChange: (addons: Addon[]) => void }) {
  const [sure, setSure] = useState(false)
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  // Switching on an add-on with code not trusted as it is now: asked here first.
  const [asking, setAsking] = useState(false)
  const act = async (work: () => Promise<Addon[]>) => {
    setBusy(true)
    try {
      const addons = await work()
      onChange(addons)
      tellOn(addons.filter((one) => one.on), addon.id, addon.name)
      setAsking(false)
      reread()
    } catch (error) {
      if (asksTrust(error)) setAsking(true)
      else {
        useStore.setState({ error: said(error) })
        // What is so now, whatever was asked for.
        await api.addons().then((answer) => onChange(answer.addons)).catch(() => undefined)
      }
    } finally {
      setBusy(false)
    }
  }
  const inside = holds(addon.contents)
  return (
    <article className="grid grid-cols-[3rem_minmax(0,1fr)_auto] gap-x-4 border-b border-divider px-4 py-3 hover:bg-accent/40" aria-label={addon.name}>
      {addon.cover ? (
        <img src={api.addonCoverUrl(addon.id, addon.version)} alt="" className="size-12 rounded-md object-cover" />
      ) : (
        <div className="flex size-12 items-center justify-center rounded-md bg-secondary" aria-hidden>
          <Puzzle className="size-5 text-faint" strokeWidth={1.5} />
        </div>
      )}
      {/* Columns where the window has the width; one under another where it has not. */}
      <div className="grid min-w-0 content-center gap-x-6 gap-y-1 text-xs leading-snug text-muted-foreground xl:grid-cols-[minmax(0,5fr)_minmax(0,2fr)_minmax(0,3fr)_minmax(0,2fr)] xl:items-center">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="flex min-w-0 items-baseline gap-2 text-sm font-semibold text-foreground">
            <span className="min-w-0 truncate" title={addon.name}>{addon.name}</span>
            {addon.version && <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{addon.version}</span>}
          </h3>
          {addon.description && <p className="max-w-prose">{addon.description}</p>}
        </div>
        <p className="min-w-0 break-words empty:hidden xl:empty:block">{[addon.author && t('by {0}', addon.author), addon.license].filter(Boolean).join(' · ')}</p>
        {addon.problem ? <p className="min-w-0 break-words text-destructive">{addon.problem}</p> : <p className="min-w-0 empty:hidden xl:empty:block">{inside}</p>}
        {addon.code && (
          <p className="flex min-w-0 items-center gap-1.5 text-warning">
            <Code className="size-3.5 shrink-0" aria-hidden />
            {addon.contents.stations && !addon.contents.sampling && !addon.contents.adjust && !addon.contents.fix ? t('Brings pages of its own') : t('Runs its own code in the engine')}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Switch
          aria-label={addon.on ? t('Switch {0} off', addon.name) : t('Switch {0} on', addon.name)}
          checked={addon.on}
          disabled={busy || (!addon.on && !!addon.problem)}
          onCheckedChange={(on) => void act(async () => (await api.switchAddon(addon.id, on)).addons)}
        />
        <Popover.Root open={menu} onOpenChange={setMenu}>
          <Popover.Trigger asChild>
            <Button variant="ghost" size="icon" className="size-8" aria-label={t('More for {0}', addon.name)} title={t('More')}>
              <Ellipsis className="size-4" aria-hidden />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="end" sideOffset={4} role="menu" aria-label={t('More for {0}', addon.name)} className="z-50 w-52 rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
              {addon.url && /^https?:\/\//.test(addon.url) && (
                <a role="menuitem" href={addon.url} target="_blank" rel="noreferrer" className={MENU_ROW} onClick={() => setMenu(false)}>
                  {t('Its page')}</a>
              )}
              <button
                type="button"
                role="menuitem"
                className={cn(MENU_ROW, 'text-destructive')}
                onClick={() => {
                  setMenu(false)
                  setSure(true)
                }}
              >
                {t('Delete')}</button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {(addon.failed || asking || sure) && (
      <div className="col-span-2 col-start-2 flex flex-col gap-2 pt-2">
        {addon.failed && <p className="text-xs leading-snug text-destructive">{addon.on && <strong className="font-semibold">{t('Not working.')} </strong>}{addon.failed}</p>}
        {asking && (
          <div role="note" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-warning/60 bg-background p-2.5 text-xs leading-snug">
            <p className="min-w-0 flex-1 basis-80">{codeWords(addon.contents)}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(async () => (await api.switchAddon(addon.id, true, true)).addons)}>
                {t('Trust and switch on')}</Button>
              <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
                {t('Cancel')}</Button>
            </div>
          </div>
        )}
        {sure && (
          <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setSure(false)}>
                {t('Keep')}</Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const answer = await api.removeAddon(addon.id)
                    reread()
                    useStore.setState({
                      notice: answer.gone
                        ? t('Deleted the add-on “{0}”.', addon.name)
                        : t('The add-on “{0}” is off; a file of it is in use, so it is deleted when the app starts next.', addon.name),
                    })
                    return answer.addons
                  })
                }
              >
                {t('Delete permanently')}</Button>
          </div>
        )}
      </div>
      )}
    </article>
  )
}

/** Add-ons: folders made by others (packs of cards, LUTs, fonts, presets, recipes; sampling options and
 * steps of Adjust, whose code runs only once it is trusted). */
export function AddonsView() {
  const [addons, setAddons] = useState<Addon[] | null>(null)
  const [waiting, setWaiting] = useState<Awaited<ReturnType<typeof api.stageAddon>> | null>(null)
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)

  const load = () =>
    api
      .addons()
      .then((answer) => setAddons(answer.addons))
      .catch((error) => useStore.setState({ error: said(error) }))
  useEffect(() => {
    void load()
  }, [])

  const take = async (picked: File) => {
    setBusy(true)
    try {
      setWaiting(await api.stageAddon(picked))
      useStore.setState({ error: '' })
    } catch (error) {
      useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
    }
  }
  const confirm = async () => {
    if (!waiting) return
    setBusy(true)
    try {
      const answer = await api.confirmAddon(waiting.token, waiting.addon.code)
      setAddons(answer.addons)
      reread()
      const { addon, former } = answer
      tellOn(answer.addons, addon.id, addon.name, former ? updated(addon, !!answer.addons.find((one) => one.id === addon.id)?.on, former) : t('Added “{0}”: it is on.', addon.name))
      setWaiting(null)
    } catch (error) {
      useStore.setState({ error: said(error) })
      setWaiting(null)
      await load()
    } finally {
      setBusy(false)
    }
  }
  const cancel = () => {
    if (waiting) void api.cancelAddon(waiting.token).catch(() => undefined)
    setWaiting(null)
  }

  const choose = () => file.current?.click()
  const guide = (
    <a href={GUIDE} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
      {t('How to make an add-on')}</a>
  )
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onDrop={(event) => {
        // A .zip let go anywhere on the station; anything else is the page's own to take.
        const zip = Array.from(event.dataTransfer.files).find((one) => one.name.toLowerCase().endsWith('.zip'))
        if (!zip) return
        event.preventDefault()
        useStore.setState({ dragging: false })
        if (!busy && !waiting) void take(zip)
      }}
    >
      <input
        ref={file}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(event) => {
          const picked = event.target.files?.[0]
          if (picked) void take(picked)
          event.target.value = ''
        }}
      />
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b px-4">
        <span className="text-xs tabular-nums text-muted-foreground">
          {addons?.length ? t('{0} installed, {1} on', addons.length, addons.filter((addon) => addon.on).length) : ''}
        </span>
        <span className="flex-1" />
        {!!addons?.length && guide}
        <Button variant="ghost" size="icon" className="size-8" aria-label={t('Look again')} title={t('Look again')} onClick={() => void load()}>
          <RefreshCw className="size-4" aria-hidden />
        </Button>
        <Button
          variant="outline"
          className="h-8"
          title={t('A folder added by hand is listed here but disabled. It is checked when enabled.')}
          onClick={() => void api.openAddonsFolder().catch((error) => useStore.setState({ error: said(error) }))}
        >
          <FolderOpen className="size-4" aria-hidden />
          {t('Open folder')}</Button>
        <Button className="h-8" disabled={busy || !!waiting} onClick={choose}>
          <Plus className="size-4" aria-hidden />
          {t('Install from ZIP')}</Button>
      </div>
      <main className="scroll-thin flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {waiting && (
          <section aria-label={t('Check before installing')} className="flex w-full shrink-0 gap-4 border-b bg-card p-4 text-sm">
            <div className="flex min-w-0 max-w-4xl flex-1 flex-col gap-2">
            <h3 className="font-bold">
              {waiting.addon.name} <span className="font-normal text-muted-foreground">{waiting.replaces ? `${waiting.replaces} → ${waiting.addon.version}` : waiting.addon.version}</span>
            </h3>
            {waiting.addon.author && <p className="text-xs text-muted-foreground">{t('by {0}', waiting.addon.author)}</p>}
            {waiting.addon.description && <p className="text-xs">{waiting.addon.description}</p>}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              {(resources(waiting.addon.contents) || !tools(waiting.addon.contents)) && (
                <>
                  <dt className="text-muted-foreground">{t('Resources')}</dt>
                  <dd>{resources(waiting.addon.contents) || t('Nothing in it yet.')}</dd>
                </>
              )}
              {tools(waiting.addon.contents) && (
                <>
                  <dt className="text-muted-foreground">{t('Tools')}</dt>
                  <dd>{tools(waiting.addon.contents)}</dd>
                </>
              )}
            </dl>
            {replacing(waiting.addon, waiting.former).map((why) => (
              <p key={why} role="alert" className="flex items-start gap-2 rounded-md border border-warning/60 p-2.5 text-xs leading-snug">
                <TriangleAlert className="mt-px size-4 shrink-0 text-warning" aria-hidden />
                {why}
              </p>
            ))}
            {waiting.addon.code && (
              <p role="note" className="flex items-start gap-2 rounded-md border border-warning/60 p-2.5 text-xs leading-snug">
                <Code className="mt-px size-4 shrink-0 text-warning" aria-hidden />
                {codeWords(waiting.addon.contents)}
              </p>
            )}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button className="h-8" disabled={busy} onClick={() => void confirm()}>
                {waiting.addon.code ? t('Trust and install') : waiting.replaces !== null ? t('Update') : t('Install')}
              </Button>
              <Button variant="ghost" className="h-8" onClick={cancel}>
                {t('Cancel')}</Button>
            </div>
          </section>
        )}
        {addons === null ? null : addons.length === 0 ? (
          !waiting && (
            <EmptyState
              icon={Puzzle}
              title={t('No add-ons yet')}
              action={
                <span className="flex flex-col items-center gap-3">
                  <Button variant="outline" disabled={busy} onClick={choose}>
                    {busy ? t('Checking…') : t('Choose an archive')}</Button>
                  {guide}
                </span>
              }
            >
              {t('Styles, LUTs, fonts, themes and tools made by others. Drop a .zip here or choose a file.')}
            </EmptyState>
          )
        ) : (
          <div>
            {addons.map((addon) => (
              <AddonRow key={addon.id} addon={addon} onChange={setAddons} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
