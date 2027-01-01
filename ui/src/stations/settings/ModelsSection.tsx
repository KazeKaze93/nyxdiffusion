import { useEffect, useMemo, useState } from 'react'

import { KitInstall } from '@/components/KitInstall'
import { ToggleGroup } from '@/components/ui/controls'
import { fileSize } from '@/lib/fileSize'
import { holding } from '@/lib/found'
import { SearchField } from '@/components/ui/search'
import { t } from '@/lib/i18n'
import { KIT_WORDS, SPEECH_KITS, MESH_KITS, STARTER_KITS, VIDEO_KITS, kitState } from '@/lib/kits'
import { cn } from '@/lib/utils'
import { QUIET_LINK } from '@/stations/civitai/CivitaiStation'
import { useStore } from '@/store'
import type { Kit, KitId } from '@/types'

/** The sets by what they do. One of an id not named here goes under the last of the tools. */
const GROUPS: { title: string; note?: string; ids: KitId[] }[] = [
  { title: t('Editing pictures'), ids: ['colour', 'edit', 'cutout', 'masks', 'erase'] },
  { title: t('Recognition'), note: t('Of the two that find text, one is enough.'), ids: ['text-light', 'text-full', 'tags', 'faces'] },
  { title: t('Animation'), ids: ['face'] },
  { title: t('Video'), note: t('The sets of Wan and SCAIL-2 share a text encoder and a VAE, and so do the two of HunyuanVideo: they are downloaded once.'), ids: [...VIDEO_KITS, 'video-ltx23', 'video-hunyuan', 'video-hunyuan-picture', 'video-scail', 'video-control', 'video-larger', 'video-larger-4'] },
  { title: t('3D'), ids: [...MESH_KITS] },
  { title: t('Generation'), ids: ['anima', 'noobai', 'illustrious', 'pony', 'realvis', 'flux1', 'flux1-schnell', 'flux3-klein', 'qwen-image', 'chroma', 'ernie', 'ideogram', 'ideogram46', 'krea-raw', 'moss', 'h3-image', 'transparent', 'krea-look', 'krea-pose'] },
  { title: t('ControlNet'), note: t('Each goes with the models it is named after.'), ids: ['control', 'control-flux1', 'control-zimage', 'control-qwen', 'control-qwen21', 'control-anima', 'control-moss'] },
  { title: t('Audio'), ids: [...SPEECH_KITS, 'speech-words', 'sound-stable', 'sound-effects', 'song-minimax', 'song-yue'] },
]
/** How many of the three columns a group takes, so that two small ones stand side by side. */
const WIDTH: Record<number, [string, string]> = { 1: ['xl:col-span-1', 'xl:grid-cols-1'], 2: ['xl:col-span-2', 'xl:grid-cols-2'], 3: ['xl:col-span-3', 'xl:grid-cols-3'] }
type Which = 'all' | 'installed' | 'available' | 'coming'

/** Those to make pictures with stand in the Catalog, Where to start, not among the tools' own. */
const ELSEWHERE: KitId[] = STARTER_KITS.filter((id) => !GROUPS.some((group) => group.ids.includes(id)))

/** Settings, Optional models: every set a tool can use, what is here and what is not. */
export function ModelsSection() {
  const all = useStore((state) => state.kits)
  const kits = useMemo(() => all?.filter((kit) => !ELSEWHERE.includes(kit.id)) ?? null, [all])
  const free = useStore((state) => state.kitsFree)
  const failed = useStore((state) => state.kitsError)
  const downloads = useStore((state) => state.downloads)
  const [words, setWords] = useState('')
  const [which, setWhich] = useState<Which>('all')
  useEffect(() => void useStore.getState().readKits(), [])
  const coming = useMemo(() => new Set((kits ?? []).filter((kit) => ['running', 'waiting', 'failed'].includes(kitState(kit, downloads).state)).map((kit) => kit.id)), [kits, downloads])
  const installed = (kits ?? []).filter((kit) => kit.ready)
  const asked = new Set(holding(kits ?? [], words, (kit) => `${KIT_WORDS[kit.id]?.title ?? ''} ${KIT_WORDS[kit.id]?.about ?? ''} ${kit.name}`).map((kit) => kit.id))
  const fits = (kit: Kit) =>
    (which === 'all' || (which === 'installed' ? kit.ready : which === 'coming' ? coming.has(kit.id) : !kit.ready)) &&
    asked.has(kit.id)
  const rest = (kits ?? []).filter((kit) => !GROUPS.some((group) => group.ids.includes(kit.id))).map((kit) => kit.id)
  const groups = GROUPS.map((group, index) => ({ ...group, kits: [...group.ids, ...(index === GROUPS.length - 2 ? rest : [])].map((id) => kits?.find((kit) => kit.id === id)).filter((kit): kit is Kit => !!kit && fits(kit)) })).filter((group) => group.kits.length)
  const tab = (value: Which, label: string, count: number) => ({ value, label: `${label} ${count}` })
  return (
    <div className="flex flex-col">
      <h2 className="sr-only">{t('Optional models')}</h2>
      <div className="sticky -top-4 z-10 -mx-1 flex flex-col gap-2 border-b bg-background px-1 pb-3 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <SearchField aria-label={t('Find a model or a tool')} placeholder={t('Find a model or a tool')} value={words} onChange={setWords} wrapClass="w-72 max-w-full" />
          {kits && (
            <ToggleGroup
              label={t('Models shown')}
              value={which}
              onValueChange={setWhich}
              items={[
                tab('all', t('All'), kits.length),
                tab('installed', t('Installed'), installed.length),
                tab('available', t('Not installed'), kits.length - installed.length),
                ...(coming.size || which === 'coming' ? [tab('coming', t('Downloading'), coming.size)] : []),
              ]}
            />
          )}
          {kits && (
            <p className="ml-auto text-xs tabular-nums text-muted-foreground">
              {t('Installed: {0}', fileSize(installed.reduce((sum, kit) => sum + kit.size, 0)))}
              {free !== null && ` · ${t('free on the disk: {0}', fileSize(free))}`}
            </p>
          )}
        </div>
      </div>
      <p className="py-3 text-xs text-muted-foreground">{t('Some tools need a model of their own. Install the ones you want; the tool works at once, without a restart.')}{' '}
        {t('Models to make pictures with:')}{' '}
        <button type="button" className={QUIET_LINK} onClick={() => useStore.getState().openCatalog('start')}>{t('Catalog › Where to start')}</button>
      </p>
      {!kits && failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
      {kits && !groups.length && <p role="status" className="text-sm text-muted-foreground">{t('Nothing matches.')}</p>}
      <div className="grid gap-x-2.5 gap-y-5 xl:grid-cols-3">
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title} className={cn('min-w-0', WIDTH[Math.min(3, group.kits.length)][0])}>
            <div className="flex flex-wrap items-baseline gap-x-3 pb-1.5">
              <h3 className="text-base font-semibold">{group.title}</h3>
              {group.note && (group.kits.length > 1 || group.ids.length < 2) && <p className="text-xs text-muted-foreground">{group.note}</p>}
            </div>
            <div className={cn('grid grid-cols-2 gap-2.5 has-[[aria-expanded=true]]:items-start', WIDTH[Math.min(3, group.kits.length)][1])}>
              {group.kits.map((kit) => <KitInstall key={kit.id} id={kit.id} row className="min-w-0 rounded-lg border bg-card p-3.5" />)}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
