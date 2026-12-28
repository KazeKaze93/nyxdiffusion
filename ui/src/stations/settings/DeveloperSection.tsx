import { useEffect, useState } from 'react'
import { Copy, FolderOpen, MessageSquareWarning, RotateCw } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { SwitchField } from '@/components/ui/controls'
import { fileSize } from '@/lib/fileSize'
import { t } from '@/lib/i18n'
import { DEBUG_KEY } from '@/stations/letter/store'
import { fail, useStore } from '@/store'
import type { EngineAbout } from '@/types'

import { desktopInvoke, reportProblem } from '@/lib/desktop'
import type { UpdateView } from './UpdatesSection'

/** Diagnostics: what the program runs on, its logs, and a report to send. */
export function DeveloperSection() {
  const invoke = desktopInvoke()
  const report = reportProblem()
  const kits = useStore((state) => state.kits)
  const [pages, setPages] = useState(() => window.localStorage.getItem(DEBUG_KEY) === '1')
  const [version, setVersion] = useState('')
  const [about, setAbout] = useState<EngineAbout | null>(null)
  const [trouble, setTrouble] = useState('')
  const [asking, setAsking] = useState(false)
  const ask = async () => {
    setAsking(true)
    try {
      setAbout(await api.about())
      setTrouble('')
    } catch (error) {
      setAbout(null)
      setTrouble((error as Error).message)
    }
    setAsking(false)
  }
  useEffect(() => {
    void ask()
    void useStore.getState().readKits()
    void invoke?.('update_state').then((view) => setVersion((view as UpdateView).current)).catch(() => undefined)
    // Asked once, when the page is opened; Check again asks for more.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const lines: [string, string][] = [
    ...(version ? [['NyxDiffusion', version] as [string, string]] : []),
    [t('Engine'), about ? t('running') : asking ? t('Checking…') : trouble],
    ...(about
      ? ([
          [t('Video card'), about.card || t('none: pictures are made on the processor')],
          ...(about.memory ? [[t('Video memory'), t('{0}, {1} free', fileSize(about.memory), fileSize(about.free))]] : []),
          ['Python', about.python],
          ['PyTorch', about.torch],
          ...(about.cuda ? [['CUDA', about.cuda]] : []),
        ] as [string, string][])
      : []),
    ...(kits ? [[t('Optional models'), t('{0} of {1} installed', kits.filter((kit) => kit.ready).length, kits.length)] as [string, string]] : []),
  ]
  const copy = async () => {
    try {
      const report = invoke ? String(await invoke('problem_report')) : ''
      const text = `${lines.map(([name, value]) => `- ${name}: ${value}`).join('\n')}\n\n${report}`
      await navigator.clipboard.writeText(text)
      useStore.setState({ error: '', notice: t('The report is copied: paste it into a message.') })
    } catch (error) {
      fail(error)
    }
  }
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <dl aria-label={t('What the program runs on')} className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-2 text-sm">
          {lines.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="min-w-0 tabular-nums [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap gap-2">
          {report && <Button variant="outline" onClick={() => void report().catch(fail)}><MessageSquareWarning aria-hidden /> {t('Report a problem…')}</Button>}
          <Button variant="outline" onClick={() => void copy()}><Copy aria-hidden /> {t('Copy the report')}</Button>
          {invoke && (
            <Button variant="outline" onClick={() => void invoke('open_logs').catch((error) => useStore.setState({ notice: '', error: String(error) }))}><FolderOpen aria-hidden /> {t('Open the folder of the logs')}</Button>
          )}
          <Button variant="outline" busy={asking} onClick={() => void ask()}><RotateCw aria-hidden /> {t('Check again')}</Button>
        </div>
        <p className="text-xs leading-snug text-muted-foreground">
          {t('The report has what is above and the last lines of the logs. Keys, tokens and your user name in paths are taken out; the lines may hold names of your files and models.')}</p>
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t('For looking into a fault')}</h3>
        <SwitchField
          label={t('Write debug files of comic pages')}
          checked={pages}
          onChange={(on) => {
            setPages(on)
            if (on) window.localStorage.setItem(DEBUG_KEY, '1')
            else window.localStorage.removeItem(DEBUG_KEY)
          }}
        />
        <p className="text-xs text-muted-foreground">{t('Saving a page also writes its grid, the crops of its pictures and report.json into the _debug folder of the comic.')}</p>
      </div>
    </section>
  )
}
