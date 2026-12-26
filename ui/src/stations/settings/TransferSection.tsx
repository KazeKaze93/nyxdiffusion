import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/controls'
import { FolderField } from '@/components/ui/folder'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { TransferLook, TransferPart } from '@/types'

const PART_WORDS: Record<TransferPart, { title: string; about: string }> = {
  packs: { title: t('Styles'), about: t('Style packs: the CSV files of the WebUI and of Style Grid.') },
  previews: { title: t('Previews of styles'), about: t('The pictures Style Grid shows for styles.') },
  presets: { title: t('Presets'), about: t('The presets of Style Grid: named sets of styles.') },
  oldPresets: { title: t('Presets from backups'), about: t('Those deleted from Style Grid that its backups still hold.') },
  favourites: { title: t('Favourites'), about: t('The styles starred in Style Grid.') },
  models: { title: t('Models'), about: t('Their folders are connected where they are; nothing is copied.') },
}
const PARTS = Object.keys(PART_WORDS) as TransferPart[]

/** The settings of a new picture there, those this engine knows, in words. */
function useTheirs(look: TransferLook | null) {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  if (!look || !options || !request) return null
  const given = { ...look.settings }
  if (given.sampler && !options.samplers.includes(given.sampler)) delete given.sampler
  if (given.scheduler && !options.schedulers.includes(given.scheduler)) delete given.scheduler
  const other = Object.entries(given).filter(([key, value]) => request[key as keyof typeof given] !== value)
  const line = [
    given.width && given.height ? `${given.width} × ${given.height}` : '',
    given.steps ? t('{0} {0|step|steps}', given.steps) : '',
    given.cfg ? `CFG ${given.cfg}` : '',
    given.sampler ?? '',
    given.scheduler ?? '',
    given.clipSkip ? `Clip skip ${given.clipSkip}` : '',
  ].filter(Boolean).join(' · ')
  return line ? { line, given, same: other.length === 0 } : null
}

/** Settings, Transfer from WebUI: what A1111, Forge or reForge has and this program does not yet. */
export function TransferSection() {
  const [found, setFound] = useState<string[]>([])
  const [connected, setConnected] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [look, setLook] = useState<TransferLook | null>(null)
  const [off, setOff] = useState<TransferPart[]>(['oldPresets'])
  const [busy, setBusy] = useState<'' | 'look' | 'take'>('')
  const [problem, setProblem] = useState('')
  const [said, setSaid] = useState('')
  const theirs = useTheirs(look)

  // The folder chosen last is the one shown, whichever answer comes last.
  const asked = useRef('')
  const see = useCallback(async (path: string) => {
    asked.current = path
    setBusy('look')
    setProblem('')
    setLook(null)
    try {
      const seen = await api.transferLook(path)
      if (asked.current !== path) return
      setLook(seen)
    } catch (error) {
      if (asked.current !== path) return
      setProblem((error as Error).message)
    }
    setBusy('')
  }, [])
  useEffect(() => {
    let live = true
    api.transfer().then(
      (answer) => {
        if (!live) return
        setFound(answer.found)
        setConnected(answer.connected)
        if (answer.found.length !== 1) return
        setFolder(answer.found[0])
        void see(answer.found[0])
      },
      (error: Error) => live && setProblem(error.message),
    )
    return () => {
      live = false
    }
  }, [see])

  const going = look ? PARTS.filter((part) => look[part].new > 0 && !off.includes(part)) : []
  const pick = (path: string) => {
    setFolder(path)
    setSaid('')
    void see(path)
  }
  const after = async () => {
    setConnected((await api.transfer()).connected)
    await useStore.getState().reloadOptions()
  }
  const take = async () => {
    if (!look) return
    setBusy('take')
    setProblem('')
    setSaid('')
    try {
      const done = await api.transferTake(look.folder, going)
      const line = going.map((part) => `${PART_WORDS[part].title.toLowerCase()}: ${done[part] ?? 0}`).join(', ')
      setSaid(`${t('Brought over: {0}.', line)}${done.leftOut ? ` ${t('Left out: {0} {0|style|styles} that no pack here holds.', done.leftOut)}` : ''}`)
      await after()
    } catch (error) {
      setProblem((error as Error).message)
    }
    try {
      setLook(await api.transferLook(look.folder))
    } catch (error) {
      setProblem((error as Error).message)
    }
    setBusy('')
  }
  const disconnect = async (path: string) => {
    setProblem('')
    try {
      await api.transferDisconnect(path)
      await after()
      if (look) setLook(await api.transferLook(look.folder))
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  return (
    <div className="flex flex-col gap-5">
      <h2 className="sr-only">{t('Transfer from WebUI')}</h2>
      <p className="text-sm text-muted-foreground">
        {t('From A1111, Forge or reForge. Nothing in the WebUI is changed, and nothing you have here is replaced. It can be repeated: only what is new comes over.')}
      </p>
      <div className="flex flex-col gap-2">
        <FolderField label={t('Folder of the WebUI')} value={folder} onChange={pick} busy={busy === 'look'} className="text-sm font-medium text-foreground" />
        {found.length > 1 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('Found on this computer')}>
            {found.map((path) => <Button key={path} type="button" variant="outline" size="sm" title={path} onClick={() => pick(path)}>{path.split(/[\\/]/).at(-1)}</Button>)}
          </div>
        )}
      </div>
      {problem && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{problem}</p>}
      {look && (
        <section aria-label={t('What to bring over')} className={cn('flex flex-col gap-3', busy === 'look' && 'opacity-60')}>
          <ul className="divide-y rounded-[6px] border bg-card">
            {PARTS.map((part) => {
              const { all, new: fresh } = look[part]
              const id = `transfer-${part}`
              return (
                <li key={part} data-transfer={part} className="flex items-center gap-3 px-3 py-2">
                  <Checkbox id={id} checked={fresh > 0 && !off.includes(part)} disabled={!fresh || !!busy} onCheckedChange={(on) => setOff(on ? off.filter((one) => one !== part) : [...off, part])} />
                  <label htmlFor={id} className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{PART_WORDS[part].title}</span>
                    <span className="block text-xs text-muted-foreground">{PART_WORDS[part].about}</span>
                    {part === 'oldPresets' && look.oldPresets.names.length > 0 && <span className="block text-xs">{look.oldPresets.names.join(', ')}</span>}
                    {part === 'packs' && look.packs.other.length > 0 && (
                      <span className="block text-xs text-warning">{t('Differ from those of the same name here, and stay as they are here: {0}', look.packs.other.join(', '))}</span>
                    )}
                  </label>
                  <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {!all ? t('none there') : !fresh ? t('all {0} are here', all) : t('{0} new of {1}', fresh, all)}
                  </span>
                </li>
              )
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={!going.length || busy === 'look'} busy={busy === 'take'} title={going.length ? undefined : t('There is nothing new to bring over.')} onClick={() => void take()}>
              {t('Bring over')}
            </Button>
            {said && <p role="status" className="min-w-0 flex-1 text-sm">{said}</p>}
          </div>
        </section>
      )}
      {theirs && (
        <section aria-label={t('Generation settings there')} className="flex flex-col gap-2 border-t pt-4">
          <h3 className="text-sm font-medium">{t('Generation settings there')}</h3>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-sm tabular-nums text-muted-foreground">{theirs.line}</p>
            <Button
              variant="outline"
              className="h-8"
              disabled={theirs.same}
              title={theirs.same ? t('Generate has these settings already.') : t('Puts these values into Generate in place of the ones there now.')}
              onClick={() => {
                const { request, setRequest } = useStore.getState()
                if (!request) return
                const was = Object.fromEntries(Object.keys(theirs.given).map((key) => [key, request[key as keyof typeof request]]))
                setRequest(theirs.given)
                const notice = t('The settings of the WebUI are in Generate.')
                useStore.setState({ notice, noticeUndo: { notice, run: () => useStore.getState().setRequest(was) } })
              }}
            >
              {t('Put into Generate')}
            </Button>
          </div>
        </section>
      )}
      {connected.length > 0 && (
        <section aria-label={t('Connected model folders')} className="flex flex-col gap-2 border-t pt-4">
          <h3 className="text-sm font-medium">{t('Connected model folders')}</h3>
          <ul className="divide-y rounded-[6px] border bg-card">
            {connected.map((path) => (
              <li key={path} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 break-all">{path}</span>
                <Button variant="outline" size="sm" title={t('Its models are no longer listed here; the files stay where they are.')} onClick={() => void disconnect(path)}>{t('Disconnect')}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
