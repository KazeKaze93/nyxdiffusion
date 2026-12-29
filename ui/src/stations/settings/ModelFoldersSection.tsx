import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'

import { api } from '@/api'
import { Button, ICON_GHOST } from '@/components/ui/button'
import { Select } from '@/components/ui/controls'
import { FolderField } from '@/components/ui/folder'
import { FOLDER_WORDS } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { noFolders, openFolder, shell } from '@/lib/saving'
import { fail, useStore } from '@/store'
import type { FileKind, ModelFolders, ModelFoldersLook } from '@/types'

/* Settings, Model folders: the folder the models are read from, and those added beside it. Nothing
 * in any of them is moved or deleted here. */

const PLAIN: FileKind[] = ['checkpoints', 'loras', 'embeddings', 'diffusion_models', 'text_encoders', 'vae', 'controlnet', 'upscale_models']
const LAYOUTS: Record<string, string> = { webui: 'A1111, Forge, reForge', comfyui: 'ComfyUI', 'stability-matrix': 'Stability Matrix' }
const OTHER: Record<string, string> = { audio_encoders: t('Audio encoders'), model_patches: t('Model patches'), latent_upscale_models: t('Latent upscalers') }
const kindWord = (kind: string) => FOLDER_WORDS[kind as FileKind] ?? OTHER[kind] ?? kind.replace(/_/g, ' ')

/** Several folders of one kind are one count. */
const countLine = (kinds: { kind: string; models: number }[]) => {
  const all = new Map<string, number>()
  for (const { kind, models } of kinds) all.set(kind, (all.get(kind) ?? 0) + models)
  return [...all].filter(([, models]) => models > 0).map(([kind, models]) => `${kindWord(kind)}: ${models}`).join(' · ')
}

function Path({ folder, there = true }: { folder: string; there?: boolean }) {
  return (
    <>
      <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{folder}</span>
      {there && !noFolders() && (
        <button type="button" className={ICON_GHOST} aria-label={t('Open the folder')} title={t('Open the folder')} onClick={() => openFolder(folder)}>
          <FolderOpen aria-hidden />
        </button>
      )}
    </>
  )
}

export function ModelFoldersSection() {
  const [now, setNow] = useState<ModelFolders | null>(null)
  const [folder, setFolder] = useState('')
  const [look, setLook] = useState<ModelFoldersLook | null>(null)
  const [kind, setKind] = useState('')
  const [busy, setBusy] = useState<'' | 'look' | 'add'>('')
  const [problem, setProblem] = useState('')
  const [said, setSaid] = useState('')
  const seen = useStore((state) => state.modelsSeen)
  const read = useCallback(() => api.modelFolders().then(setNow, (error: Error) => setProblem(error.message)), [])
  useEffect(() => void read(), [read, seen])

  // The folder chosen last is the one shown, whichever answer comes last.
  const asked = useRef('')
  const see = async (path: string) => {
    asked.current = path
    setFolder(path)
    setLook(null)
    setKind('')
    setProblem('')
    setSaid('')
    setBusy('look')
    try {
      const found = await api.lookModelFolder(path)
      if (asked.current !== path) return
      setLook(found)
      setKind(found.kind)
    } catch (error) {
      if (asked.current !== path) return
      setProblem((error as Error).message)
    }
    setBusy('')
  }
  const changed = async () => {
    await read()
    await useStore.getState().lookForModels(true)
  }
  const add = async () => {
    if (!look) return
    setBusy('add')
    setProblem('')
    try {
      const { folder: added, models } = await api.addModelFolder(look.folder, look.layout ? '' : kind)
      setSaid(t('Added: {0}. {1} {1|model|models} in it.', added, models))
      setFolder('')
      setLook(null)
      await changed()
    } catch (error) {
      setProblem((error as Error).message)
    }
    setBusy('')
  }
  const takeOff = async (path: string) => {
    setProblem('')
    setSaid('')
    try {
      await api.transferDisconnect(path)
      await changed()
    } catch (error) {
      setProblem((error as Error).message)
    }
  }
  const invoke = shell()
  const known = !!look?.layout && look.kinds.length > 0 && look.kinds.every((one) => one.read)
  return (
    <div className="flex flex-col gap-5">
      <h2 className="sr-only">{t('Model folders')}</h2>
      <section aria-label={t('Main folder of models')} data-setting="models-main" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('Main folder of models')}</h3>
        <div className="flex items-center gap-2 rounded-[6px] border bg-card px-3 py-1.5">
          {now && (now.folder ? <Path folder={now.folder} /> : <span className="min-w-0 flex-1 text-sm text-muted-foreground">{t('Not chosen')}</span>)}
          <Button variant="outline" size="sm" className="ml-auto shrink-0" disabled={!invoke} title={invoke ? t('Opens the settings of the start. The engine starts anew after them.') : noFolders() || undefined} onClick={() => void invoke?.('open_setup').catch(fail)}>
            {t('Change…')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('What you download goes into it.')}</p>
      </section>
      <section aria-label={t('More folders')} data-setting="models-more" className="flex flex-col gap-3 border-t pt-4">
        <h3 className="text-sm font-medium">{t('More folders')}</h3>
        <p className="text-sm text-muted-foreground">{t('A ComfyUI, an A1111, Forge or reForge, a folder on another disk. The models are used where they are: nothing is copied, moved or deleted.')}</p>
        {!!now?.added.length && (
          <ul aria-label={t('Added folders')} className="divide-y rounded-[6px] border bg-card">
            {now.added.map((one) => (
              <li key={one.folder} className="flex items-center gap-2 px-3 py-1.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-center gap-1"><Path folder={one.folder} there={one.there} /></div>
                  <span className={one.there ? 'text-xs tabular-nums text-muted-foreground' : 'text-xs text-warning'}>
                    {one.there ? countLine(one.kinds) || t('No models in it') : t('Not there now. Its models come back when the disk is connected.')}
                  </span>
                  {!!one.hidden && <span className="text-xs text-muted-foreground">{t('{0} {0|model is|models are} left out: a folder read before has the same {0|name|names}.', one.hidden)}</span>}
                </div>
                <Button variant="outline" size="sm" className="shrink-0" aria-label={t('Take off {0}', one.folder)} title={t('Its models are no longer listed here; the files stay where they are.')} onClick={() => void takeOff(one.folder)}>{t('Take off')}</Button>
              </li>
            ))}
          </ul>
        )}
        <FolderField label={t('Add a folder of models')} value={folder} onChange={(path) => void see(path)} busy={busy === 'look'} className="text-sm font-medium text-foreground" />
        {look && (
          <div className="flex flex-wrap items-center gap-3">
            {look.layout ? (
              <p className="min-w-0 flex-1 text-sm">{[LAYOUTS[look.layout], countLine(look.kinds) || t('No models in it')].filter(Boolean).join(' · ')}</p>
            ) : (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-sm">
                <span>{t('{0} {0|model|models}. What is in this folder?', look.models)}</span>
                <Select label={t('Kind of models')} className="w-auto" placeholder={t('Choose…')} value={kind} onValueChange={setKind} items={PLAIN.map((one) => ({ value: one, label: FOLDER_WORDS[one] }))} />
              </div>
            )}
            <Button busy={busy === 'add'} disabled={known || (!look.layout && !kind)} title={known ? t('The models of this folder are listed here already.') : undefined} onClick={() => void add()}>{t('Add')}</Button>
          </div>
        )}
        {known && <p className="text-sm text-muted-foreground">{t('The models of this folder are listed here already.')}</p>}
        {problem && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{problem}</p>}
        {said && <p role="status" className="text-sm [overflow-wrap:anywhere]">{said}</p>}
      </section>
    </div>
  )
}
