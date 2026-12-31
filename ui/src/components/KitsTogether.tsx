import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { KIT_WORDS, STARTER_WORDS, kitState, together, unfinished } from '@/lib/kits'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { Kit, KitId, KitPlan } from '@/types'

/* Several sets of models fetched by one press. The server counts them (kits.rs, plan), keeps which
 * were asked for over a restart, and fetches each file once; here they are ticked, followed,
 * stopped and gone on with. */

const titleOf = (id: KitId) => (STARTER_WORDS[id] ?? KIT_WORDS[id])?.title ?? id
const titles = (kits: Kit[]) => kits.map((kit) => titleOf(kit.id)).join(', ')

/** What these sets come to together; the last count stays while a new one is on its way. */
function usePlan(kits: Kit[], stamp: string): { plan: KitPlan | null; failed: string } {
  const ids = kits.map((kit) => kit.id).join()
  const known = useStore((state) => state.kits)
  const [counted, setCounted] = useState<{ plan: KitPlan | null; failed: string }>({ plan: null, failed: '' })
  useEffect(() => {
    if (!ids) return setCounted({ plan: null, failed: '' })
    let live = true
    api.planKits(ids.split(',') as KitId[]).then(
      (plan) => live && setCounted({ plan, failed: '' }),
      (error: Error) => live && setCounted({ plan: null, failed: error.message }),
    )
    return () => {
      live = false
    }
  }, [ids, known, stamp])
  return counted
}

/** Asks for sets; says of each that could not be, why. */
function useInstall() {
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState<string[]>([])
  const install = async (kits: Kit[]) => {
    setBusy(true)
    setWrong([])
    try {
      const { refused } = await api.installKits(kits.map((kit) => kit.id))
      setWrong(refused.map((one) => `${titleOf(one.id)}: ${one.error}`))
      // Those that were refused stay ticked.
      useStore.getState().pickKits(refused.map((one) => one.id))
    } catch (error) {
      setWrong([(error as Error).message])
    }
    await useStore.getState().readDownloads()
    setBusy(false)
  }
  return { busy, wrong, install, clear: () => setWrong([]) }
}

function Wrong({ lines }: { lines: string[] }) {
  return lines.length ? <div role="alert" className="flex basis-full flex-col gap-0.5 break-words text-xs text-destructive">{lines.map((line) => <p key={line}>{line}</p>)}</div> : null
}

/** Where a count stands against the room on the disks; null while all of it fits. */
const noRoom = (plan: KitPlan | null) => {
  const room = plan?.rooms.find((one) => one.short)
  return room ? t('Not enough room on the disk of {0}: {1} needed, {2} free.', room.folder, shortSize(room.need), shortSize(room.free ?? 0)) : null
}

/** The sets that were asked for and did not all come: go on from what came, or give them up. Nothing
 * when there are none. */
export function KitsLeft({ className }: { className?: string }) {
  const kits = useStore((state) => state.kits)
  const downloads = useStore((state) => state.downloads)
  const wanted = useStore((state) => state.kitsWanted)
  const left = unfinished(kits, downloads, wanted)
  const { plan } = usePlan(left, left.map((kit) => kitState(kit, downloads).state).join())
  const { busy, wrong, install } = useInstall()
  const [leaving, setLeaving] = useState(false)
  if (!left.length) return null
  const short = noRoom(plan)
  const discard = async () => {
    setLeaving(true)
    await api.forgetKits(left.map((kit) => kit.id)).catch((error: Error) => useStore.setState({ error: error.message }))
    await useStore.getState().readDownloads()
    setLeaving(false)
  }
  return (
    <section aria-label={t('Not finished')} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', className)}>
      <div className="min-w-48 flex-1 text-xs text-muted-foreground">
        <p className="text-sm text-foreground">{t('Not finished: {0}', titles(left))}</p>
        <p className={cn('tabular-nums', short && 'text-warning')}>{short ?? (plan ? t('{0} left to download', shortSize(plan.missing)) : '\u00a0')}</p>
      </div>
      <Button variant="outline" size="sm" busy={busy} disabled={!!short || leaving} onClick={() => void install(left)}><Download aria-hidden /> {t('Resume download')}</Button>
      <Button variant="ghost" size="sm" busy={leaving} disabled={busy} title={t('Deletes the partly downloaded files and stops offering to resume them.')} onClick={() => void discard()}>{t('Discard download')}</Button>
      <Wrong lines={wrong} />
    </section>
  )
}

/** The line over the models offered: what to tick for, what the ticked ones come to with the one
 * button, how far they are, or what was left unfinished. It is there from the start, so that
 * nothing under it moves. */
export function KitsTogether({ ids, className }: { ids: readonly KitId[]; className?: string }) {
  const kits = useStore((state) => state.kits)
  const downloads = useStore((state) => state.downloads)
  const wanted = useStore((state) => state.kitsWanted)
  const picked = useStore((state) => state.kitsPicked)
  const free = useStore((state) => state.kitsFree)
  const states = new Map((kits ?? []).map((kit) => [kit.id, kitState(kit, downloads).state]))
  const busyOne = (kit: Kit) => ['running', 'waiting'].includes(states.get(kit.id) ?? '')
  // Named in the order they stand on the page.
  const chosen = ids.flatMap((id) => (kits ?? []).filter((kit) => kit.id === id && picked.includes(id) && !kit.ready && !busyOne(kit)))
  const asked = (kits ?? []).filter((kit) => wanted.includes(kit.id))
  const live = asked.filter(busyOne)
  const left = unfinished(kits, downloads, wanted)
  const { plan, failed } = usePlan(chosen, '')
  const { busy, wrong, install, clear } = useInstall()
  const [stopping, setStopping] = useState(false)
  const short = noRoom(plan)
  const stop = async () => {
    setStopping(true)
    await api.stopKits(live.map((kit) => kit.id)).catch((error: Error) => useStore.setState({ error: error.message }))
    await useStore.getState().readDownloads()
    setStopping(false)
  }
  const box = cn('sticky -top-4 z-10 flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-2.5', className)
  if (!kits) return null
  if (chosen.length) {
    const facts = plan && [
      plan.shared > 0 && t('{0} is shared by them and comes once', shortSize(plan.shared)),
      plan.here > 0 && t('{0} already here', shortSize(plan.here)),
      plan.coming > 0 && t('{0} on its way', shortSize(plan.coming)),
      !short && plan.rooms[0]?.free != null && t('free on the disk: {0}', shortSize(plan.rooms[0].free)),
    ].filter(Boolean).join(' · ')
    return (
      <section aria-label={t('Download together')} className={box}>
        <div className="min-w-48 flex-1 text-xs text-muted-foreground">
          <p className="truncate text-sm text-foreground" title={titles(chosen)}>{t('{0} {0|model|models} picked: {1}', chosen.length, titles(chosen))}</p>
          <p className={cn('tabular-nums', (short || failed) && 'text-warning')}>{short ?? (failed || facts || '\u00a0')}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => { clear(); useStore.getState().pickKits([]) }}>{t('Clear the choice')}</Button>
        <Button busy={busy} disabled={!plan || !!short} onClick={() => void install(chosen)}>
          <Download aria-hidden /> {plan ? t('Download and install · {0}', shortSize(plan.missing)) : t('Download and install')}
        </Button>
        <Wrong lines={wrong} />
      </section>
    )
  }
  if (live.length) {
    const { size, done } = together(asked, downloads)
    const share = size ? Math.min(1, done / size) : 0
    return (
      <section aria-label={t('Download together')} className={box}>
        <div className="flex min-w-48 flex-1 flex-col gap-1.5 text-xs text-muted-foreground">
          <p className="truncate text-sm text-foreground" title={titles(live)}>{t('Downloading: {0}', titles(live))}</p>
          <div role="progressbar" aria-label={t('All together')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(share * 100)} className="h-1.5 overflow-hidden rounded bg-muted">
            <div className="nx-fill h-full bg-progress" style={{ transform: `scaleX(${share})` }} />
          </div>
          <p className="tabular-nums">
            {t('{0} of {1}', shortSize(done), shortSize(size))}
            {left.length > 0 && <span className="text-destructive"> · {t('Not finished: {0}', titles(left))}</span>}
          </p>
        </div>
        {left.length > 0 && <Button variant="outline" size="sm" busy={busy} onClick={() => void install(left)}>{t('Resume download')}</Button>}
        <Button variant="outline" size="sm" busy={stopping} title={t('The downloaded part is kept, so you can resume later.')} onClick={() => void stop()}>{t('Stop')}</Button>
        <Wrong lines={wrong} />
      </section>
    )
  }
  if (left.length) return <div className={box}><KitsLeft className="flex-1" /><Wrong lines={wrong} /></div>
  return (
    <section aria-label={t('Download together')} className={box}>
      <p className="flex-1 text-sm text-muted-foreground">{t('Tick several models to download them together: a file they share comes once.')}</p>
      {free !== null && <p className="text-xs tabular-nums text-muted-foreground">{t('free on the disk: {0}', shortSize(free))}</p>}
      <Wrong lines={wrong} />
    </section>
  )
}
