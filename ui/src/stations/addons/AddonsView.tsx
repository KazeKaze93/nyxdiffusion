import { useEffect, useRef, useState } from 'react'

import { Answered, api } from '@/api'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { useStore } from '@/store'
import type { Addon } from '@/types'
import { t } from '@/lib/i18n'

const said = (error: unknown) => (error instanceof Error ? error.message : String(error))
const asksTrust = (error: unknown) => error instanceof Answered && error.body.trust === true
const CODE_WORDS =
  t('It runs its own code in the engine, with the same rights as NyxDiffusion: it can read and change your files. Go on only if you trust whoever made it.')
/** Options came or went with an add-on: the sampling panel reads them anew. */
const reread = () => void useStore.getState().reloadOptions()

/** What an add-on holds, in a few words: "3 packs (412 cards) · 2 fonts". */
function holds(contents: Addon['contents']) {
  const count = (n: number | undefined, one: string, many: string) => (n ? `${n} ${n === 1 ? one : many}` : '')
  return [
    contents.packs ? `${count(contents.packs, 'pack', 'packs')} (${count(contents.cards, 'card', 'cards')})` : '',
    count(contents.luts, 'LUT', 'LUTs'),
    count(contents.fonts, 'font', 'fonts'),
    count(contents.looks, 'look', 'looks'),
    count(contents.recipes, 'recipe', 'recipes'),
    count(contents.sampling, t('sampling option'), t('sampling options')),
    count(contents.adjust, t('step of Adjust'), t('steps of Adjust')),
    count(contents.fix, t('tool of Fix'), t('tools of Fix')),
    count(contents.stations, t('station'), t('stations')),
    count(contents.mockups, t('mock-up template'), t('mock-up templates')),
    count(contents.themes, 'theme', 'themes'),
    count(contents.setups, t('setup'), t('setups')),
    count(contents.locales, 'translation', 'translations'),
  ]
    .filter(Boolean)
    .join(' · ')
}

function AddonCard({ addon, onChange }: { addon: Addon; onChange: (addons: Addon[]) => void }) {
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  // Switching on an add-on with code not trusted as it is now: asked here first.
  const [asking, setAsking] = useState(false)
  const act = async (work: () => Promise<Addon[]>) => {
    setBusy(true)
    try {
      onChange(await work())
      useStore.setState({ error: '' })
      setAsking(false)
      reread()
    } catch (error) {
      if (asksTrust(error)) setAsking(true)
      else useStore.setState({ error: said(error) })
    } finally {
      setBusy(false)
    }
  }
  const inside = holds(addon.contents)
  return (
    <article className="flex gap-3 rounded-lg border bg-card p-3.5" aria-label={addon.name}>
      {addon.cover ? (
        <img src={api.addonCoverUrl(addon.id, addon.version)} alt="" className="size-20 shrink-0 rounded-md border object-cover" />
      ) : (
        <div className="size-20 shrink-0 rounded-md border bg-secondary" aria-hidden />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <h3 className="min-w-0 truncate text-sm font-bold">{addon.name}</h3>
          {addon.version && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{addon.version}</span>}
          <span className="flex-1" />
          <Switch
            aria-label={addon.on ? t('Switch {0} off', addon.name) : t('Switch {0} on', addon.name)}
            checked={addon.on}
            disabled={busy || (!addon.on && !!addon.problem)}
            onCheckedChange={(on) => void act(async () => (await api.switchAddon(addon.id, on)).addons)}
          />
        </div>
        {(addon.author || addon.license) && (
          <p className="text-xs text-muted-foreground">{[addon.author && `by ${addon.author}`, addon.license].filter(Boolean).join(' · ')}</p>
        )}
        {addon.description && <p className="text-xs leading-snug">{addon.description}</p>}
        {addon.problem ? (
          <p className="text-xs leading-snug text-destructive">{addon.problem}</p>
        ) : (
          inside && <p className="text-xs text-muted-foreground">{inside}</p>
        )}
        {addon.code && <p className="text-xs font-medium">{t('Runs its own code in the engine')}</p>}
        {addon.failed && <p className="text-xs leading-snug text-destructive">{addon.failed}</p>}
        {asking && (
          <div className="flex flex-col gap-2 rounded-[6px] border bg-background p-2.5 text-xs leading-snug">
            <p>{CODE_WORDS}</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => void act(async () => (await api.switchAddon(addon.id, true, true)).addons)}>
                {t('Trust and switch on')}</Button>
              <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
                {t('Cancel')}</Button>
            </div>
          </div>
        )}
        <div className="mt-auto flex items-center gap-2 pt-1">
          {addon.url && /^https?:\/\//.test(addon.url) && (
            <a href={addon.url} target="_blank" rel="noreferrer" className="text-xs underline-offset-2 hover:underline">
              {t('Its page')}</a>
          )}
          <span className="flex-1" />
          {sure ? (
            <>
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
                {t('Delete for good')}</Button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setSure(true)}
              className="h-[30px] rounded-md px-2 text-xs text-destructive outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {t('Delete')}</button>
          )}
        </div>
      </div>
    </article>
  )
}

/** Add-ons: folders made by others (packs of cards, LUTs, fonts, looks, recipes; sampling options and
 * steps of Adjust, whose code runs only once it is trusted). */
export function AddonsView() {
  const [addons, setAddons] = useState<Addon[] | null>(null)
  const [waiting, setWaiting] = useState<{ token: string; addon: Addon; replaces: string | null } | null>(null)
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
      useStore.setState({ error: '', notice: t('Added “{0}”: it is on.', answer.addon.name) })
      setWaiting(null)
    } catch (error) {
      useStore.setState({ error: said(error) })
      setWaiting(null)
    } finally {
      setBusy(false)
    }
  }
  const cancel = () => {
    if (waiting) void api.cancelAddon(waiting.token).catch(() => undefined)
    setWaiting(null)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <aside className="scroll-thin flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-card p-3">
        <h2 className="text-sm font-medium">{t('Add an add-on')}</h2>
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
        {waiting ? (
          <div className="flex flex-col gap-2 rounded-[6px] border bg-background p-2.5 text-xs">
            <p className="text-sm font-bold">
              {waiting.addon.name} <span className="font-normal text-muted-foreground">{waiting.addon.version}</span>
            </p>
            {waiting.addon.author && <p className="text-muted-foreground">{t('by')}{' '}{waiting.addon.author}</p>}
            <p>{holds(waiting.addon.contents) || t('Nothing in it yet.')}</p>
            {waiting.replaces !== null && (
              <p>
                {t('It takes the place of the one here now (')}{waiting.replaces} → {waiting.addon.version}).
              </p>
            )}
            {waiting.addon.code && <p className="font-medium leading-snug">{CODE_WORDS}</p>}
            <div className="flex gap-2 pt-1">
              <Button className="h-8" disabled={busy} onClick={() => void confirm()}>
                {waiting.addon.code ? t('Trust and add') : waiting.replaces !== null ? t('Update') : t('Add')}
              </Button>
              <Button variant="ghost" className="h-8" onClick={cancel}>
                {t('Cancel')}</Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" className="h-9 shrink-0" disabled={busy} onClick={() => file.current?.click()}>
            {busy ? t('Checking…') : t('Open an add-on .zip')}
          </Button>
        )}
        <p className="text-xs leading-snug text-muted-foreground">
          {t('An add-on holds packs of cards, LUTs, fonts, looks, recipes, sampling options, themes and translations. Anything else in it, a program or a script, is not taken; code for its sampling options only when it says so, and only once you trust it. It is checked before it is added, and you see what is in it first.')}</p>
        <hr />
        <Button
          variant="outline"
          className="h-9 shrink-0"
          onClick={() => void api.openAddonsFolder().catch((error) => useStore.setState({ error: said(error) }))}
        >
          {t('Open the add-ons folder')}</Button>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('A folder put there by hand is listed here, off. It is checked when you switch it on.')}</p>
        <Button variant="ghost" className="h-8 shrink-0" onClick={() => void load()}>
          {t('Look again')}</Button>
      </aside>
      <main className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4 pt-3">
        {addons === null ? null : addons.length === 0 ? (
          <p className="mx-auto mt-16 max-w-md text-center text-sm text-muted-foreground">
            {t('No add-ons yet. An add-on brings packs of cards, LUTs, fonts, looks or recipes someone else has made. Open its .zip on the left.')}</p>
        ) : (
          <>
            <p className="mb-2 text-xs tabular-nums text-muted-foreground">
              {addons.length} {addons.length === 1 ? 'add-on' : 'add-ons'}, {addons.filter((addon) => addon.on).length} {' '}{t('on')}</p>
            <div className="grid items-start gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))' }}>
              {addons.map((addon) => (
                <AddonCard key={addon.id} addon={addon} onChange={setAddons} />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
