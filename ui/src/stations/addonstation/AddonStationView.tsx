import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal, Puzzle, RotateCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { PinButton } from '@/components/AddonFolder'
import { folderRows, type StationRow, type Unavailable } from '@/lib/addonStations'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { AddonStation, StationAsk } from '@/types'

/** The largest picture a page may hand the library, in bytes. */
const MOST = 64 * 1024 * 1024
/** The colours and fonts of the page a station's page is told of, to look like the app. */
const TOKENS = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary', 'primary-foreground',
  'secondary', 'secondary-foreground', 'muted', 'muted-foreground', 'accent', 'accent-foreground', 'destructive',
  'destructive-foreground', 'border', 'input', 'ring', 'radius', 'font-sans', 'font-mono',
]

/** What each call lets a page do, in the words the station's menu uses. */
export const ASK_WORDS: Record<StationAsk, string> = {
  'pictures.picked': t('See which pictures are picked'),
  'picture.read': t('Read the picked pictures'),
  'picture.add': t('Add pictures to the library'),
  notify: t('Show short notes'),
}

/** Whether this browser holds a station's page to the connections the server allows it, all of them
 * (PAGE_CONNECTIONS in app/server/src/lib.rs): Chromium, and WebView2 with it, from 152. */
const closed = () => Number(/Chrom(?:e|ium)\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0) >= 152

/** The station of an add-on on the page, or undefined when it is not there (any more). */
export const useAddonStation = (): AddonStation | undefined =>
  useStore((state) => state.addonStations.find((entry) => entry.key === state.station))

/** The row of the station of an add-on on the page, as the folder lists it: also when it cannot
 * be opened (its add-on off, untrusted, broken or not installed), from its pin's words. */
export function useStationRow(): StationRow | undefined {
  const station = useStore((state) => state.station)
  const all = useStore((state) => state.allStations)
  const pins = useStore((state) => state.options?.setup?.addonPins)
  if (!station.startsWith('station:')) return undefined
  const rows = folderRows(all, pins ?? [], station)
  return [...rows.pinned, ...rows.other, ...rows.unavailable].find((row) => row.key === station)
}

/** What the work area says of a station that cannot be opened, and what helps. */
const CARDS: Record<Unavailable, { title: string; help: string }> = {
  off: { title: t('This station’s add-on is switched off.'), help: t('Switch on {0} in Add-ons to open this station again.') },
  missing: { title: t('This station’s add-on is not installed.'), help: t('Install {0} in Add-ons to open this station again.') },
  trust: { title: t('This add-on needs your trust again.'), help: t('{0} has changed. Review it in Add-ons before opening this station.') },
  problem: { title: t('This station is unavailable.'), help: t('Open Add-ons to see what went wrong.') },
}

function UnavailableCard() {
  const row = useStationRow()
  const { title, help } = CARDS[row?.unavailable ?? 'missing']
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div role="status" className="flex max-w-sm flex-col gap-2 rounded-panel border bg-card p-4 text-sm shadow-elevation-1">
        <p className="flex items-center gap-2 font-medium">
          <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden />
          {title}
        </p>
        <p className="text-muted-foreground">{row ? help.replace('{0}', row.addonName) : t('Open Add-ons to install its add-on again.')}</p>
        <div className="mt-1 flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => useStore.getState().goTo('addons')}>
            <Puzzle className="size-4" aria-hidden />
            {t('Manage add-ons')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => useStore.getState().showResults()}>
            {t('Go to Results')}
          </Button>
        </div>
      </div>
    </div>
  )
}

const theme = () => {
  const style = getComputedStyle(document.documentElement)
  const tokens: Record<string, string> = {}
  for (const name of TOKENS) tokens[name] = style.getPropertyValue(`--${name}`).trim()
  return { dark: document.documentElement.classList.contains('dark'), tokens }
}

type Message = { nyxd?: unknown; id?: unknown; call?: unknown; args?: unknown }

/** The station of an add-on: its own page in a sandboxed frame (scripts only: no reach into the
 * app's storage, cookies or routes; the server lets it make no requests). It asks the app for
 * what it needs by `postMessage`, `{nyxd: 1, id, call, args}`, and is answered `{nyxd: 1, id,
 * ok, value | error}`; only the calls its description lists are answered. `hello` is always
 * answered, and `{nyxd: 1, event: 'theme'}` is sent when the theme changes. */
export function AddonStationView() {
  const station = useAddonStation()
  const reloads = useStore((state) => state.stationReloads)
  const frame = useRef<HTMLIFrameElement>(null)
  // Pictures the page added itself: it may read them back, as it may the picked ones.
  const added = useRef(new Set<string>())

  // The list of stations is read anew now and then: it is still the same page, with the pictures it added.
  const key = station?.key
  useEffect(() => {
    added.current = new Set()
  }, [key, reloads])

  useEffect(() => {
    if (!station) return
    const send = (data: unknown, transfer: Transferable[] = []) => frame.current?.contentWindow?.postMessage(data, '*', transfer)
    const answer = async (call: string, args: Record<string, unknown>): Promise<[unknown, Transferable[]]> => {
      if (call === 'hello')
        return [{ api: 1, addon: { id: station.addon, name: station.addonName }, station: { name: station.name, label: station.label }, asks: station.asks, theme: theme(), language: window.localStorage.getItem('nyxdiffusion.language') || 'en' }, []]
      if (!(call in ASK_WORDS)) throw new Error(t('There is no “{0}” to ask for.', call.slice(0, 40)))
      if (!station.asks.includes(call as StationAsk)) throw new Error(t('This station did not say it would ask for “{0}”.', call))
      const { tray } = useStore.getState()
      if (call === 'pictures.picked')
        return [tray.map((picture) => ({ id: picture.id, width: picture.width, height: picture.height, words: picture.params.prompt ?? '' })), []]
      if (call === 'picture.read') {
        const id = typeof args.id === 'string' ? args.id : ''
        if (!tray.some((picture) => picture.id === id) && !added.current.has(id)) throw new Error(t('That picture is not picked.'))
        const response = await fetch(api.imageUrl(id, 'full'))
        if (!response.ok) throw new Error(t('That picture is not in the library.'))
        const data = await response.arrayBuffer()
        return [{ type: response.headers.get('content-type') || 'image/png', data }, [data]]
      }
      if (call === 'picture.add') {
        const given = args.data
        const blob = given instanceof Blob ? given : given instanceof ArrayBuffer ? new Blob([given], { type: 'image/png' }) : null
        if (!blob || !blob.size) throw new Error(t('Give the picture as a Blob or an ArrayBuffer.'))
        if (blob.size > MOST) throw new Error(t('That picture is too big.'))
        const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim().slice(0, 80) : `${station.label}.png`
        const { picture } = await api.addToLibrary(blob, name)
        added.current.add(picture.id)
        void useStore.getState().loadLibraryAgain()
        return [{ id: picture.id, width: picture.width, height: picture.height }, []]
      }
      const text = typeof args.text === 'string' ? args.text.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
      if (!text) throw new Error(t('Give the note’s text.'))
      useStore.setState({ notice: `${station.label}: ${text}`, noticeUndo: null, error: '' })
      return [true, []]
    }
    const heard = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return
      const data = event.data as Message
      if (!data || typeof data !== 'object' || data.nyxd !== 1 || typeof data.call !== 'string') return
      const args = data.args && typeof data.args === 'object' ? (data.args as Record<string, unknown>) : {}
      answer(data.call, args).then(
        ([value, transfer]) => send({ nyxd: 1, id: data.id, ok: true, value }, transfer),
        (error: unknown) => send({ nyxd: 1, id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
      )
    }
    window.addEventListener('message', heard)
    const watcher = new MutationObserver(() => send({ nyxd: 1, event: 'theme', value: theme() }))
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => {
      window.removeEventListener('message', heard)
      watcher.disconnect()
    }
  }, [station])

  if (!station) return <UnavailableCard />
  return (
    <iframe
      key={`${station.key}:${reloads}`}
      ref={frame}
      title={station.label}
      src={api.addonPageUrl(station.addon, station.name, station.page)}
      sandbox="allow-scripts"
      className="min-h-0 flex-1 border-0 bg-background"
    />
  )
}

/** The right of the top bar on a station of an add-on: its add-on's name, and a menu to load
 * the page again and to see what it may do. */
export function AddonStationMenu() {
  const station = useAddonStation()
  const row = useStationRow()
  const [open, setOpen] = useState(false)
  if (!row) return null
  if (!station)
    return (
      <span className="ml-auto flex min-w-0 shrink items-center gap-1.5 pl-3">
        <span className="truncate text-xs text-muted-foreground" title={t('The add-on this station comes from')}>
          {row.addonName}
        </span>
        <PinButton row={row} size="bar" />
      </span>
    )
  return (
    <span className="ml-auto flex min-w-0 shrink items-center gap-1.5 pl-3">
      <span className="truncate text-xs text-muted-foreground" title={t('The add-on this station comes from')}>
        {station.addonName}
      </span>
      <PinButton row={row} size="bar" />
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" aria-label={t('More')} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
            <MoreHorizontal className="size-4" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={6} collisionPadding={8} className="z-50 flex w-72 flex-col gap-1 rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                useStore.getState().reloadStation()
              }}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <RotateCw className="size-4 text-muted-foreground" aria-hidden />
              {t('Load the page again')}
            </button>
            <div className="flex flex-col gap-1 border-t px-2 pb-1.5 pt-2 text-xs">
              <span className="flex items-center gap-2 font-medium">
                <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
                {t('What it can do')}
              </span>
              {station.asks.length ? (
                <ul className="list-disc pl-8 text-muted-foreground">
                  {station.asks.map((ask) => (
                    <li key={ask}>{ASK_WORDS[ask]}</li>
                  ))}
                </ul>
              ) : (
                <span className="pl-6 text-muted-foreground">{t('Nothing of the app: it only shows its page.')}</span>
              )}
              <span className="pl-6 text-muted-foreground">{closed()
                  ? t('It cannot reach your files, the network or the rest of the app.')
                  : t('It cannot reach your files or the rest of the app. This browser may still let it reach the network: open it only if you trust whoever made it.')}</span>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </span>
  )
}
