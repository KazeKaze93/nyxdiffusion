import { useEffect, useState } from 'react'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { KitsTogether } from '@/components/KitsTogether'
import { TourHint } from '@/components/Tour'
import { STARTER_KITS } from '@/lib/kits'
import { StarterCards } from '@/stations/compose/Starters'
import { useWork } from '@/lib/work'
import { useStore } from '@/store'

import { CivitaiSearch, useIndex } from './CivitaiStation'
import { HubStation } from './HubStation'
import { DownloadsPart } from './LeftParts'
import { UpdatesView, updateOf, useUpdates } from './Updates'

/* The Catalog: models from Civitai and Hugging Face, what is being downloaded, and newer versions
 * of what is here. The two searches stay as they were left
 * while another tab is on show. */

type Tab = 'start' | 'civitai' | 'huggingface' | 'downloads' | 'updates'
const TAB_KEY = 'nyxdiffusion.models.source'

function storedTab(): Tab {
  const { catalogAsked, options } = useStore.getState()
  if (catalogAsked) return catalogAsked.tab
  if (options?.models.length === 0) return 'start'
  try {
    return localStorage.getItem(TAB_KEY) === 'huggingface' ? 'huggingface' : 'civitai'
  } catch {
    return 'civitai'
  }
}

export interface Pick {
  id: number
  version: number | null
}

export function CatalogStation() {
  const [tab, setTabNow] = useState<Tab>(storedTab)
  // A search is made on the first look at its tab, not before.
  const [seen, setSeen] = useState<Tab[]>([tab])
  const [pick, setPick] = useWork<Pick | null>('civitai:pick', '', null) // there again after another station
  const updates = useUpdates((state) => state.rows)
  const index = useIndex()
  const running = useStore((state) => state.downloads.filter((job) => job.state === 'waiting' || job.state === 'running').length)
  const keyAsked = useStore((state) => state.keyAsked)
  const setTab = (next: Tab) => {
    setTabNow(next)
    setSeen((was) => (was.includes(next) ? was : [...was, next]))
    if (next !== 'civitai' && next !== 'huggingface') return
    try {
      localStorage.setItem(TAB_KEY, next)
    } catch {
      // A page that cannot keep it opens on Civitai next time.
    }
  }
  useEffect(() => {
    void useStore.getState().readDownloads()
  }, [])
  // The key was asked for from elsewhere (a draft post, the start): its row is on the tab of its site.
  useEffect(() => {
    if (keyAsked) setTab(useStore.getState().keySite)
  }, [keyAsked])
  // Opened from a station that lacks a model: on the tab and the purpose it asked for, once.
  const catalogAsked = useStore((state) => state.catalogAsked)
  const [purpose, setPurpose] = useState({ value: catalogAsked?.purpose ?? '', at: 0 })
  useEffect(() => {
    if (!catalogAsked) return
    setTabNow(catalogAsked.tab)
    setSeen((was) => (was.includes(catalogAsked.tab) ? was : [...was, catalogAsked.tab]))
    if (catalogAsked.purpose) setPurpose((was) => ({ value: catalogAsked.purpose, at: was.at + 1 }))
    useStore.setState({ catalogAsked: null })
  }, [catalogAsked])
  const newer = updates?.filter((one) => updateOf(one)).length ?? 0
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'start', label: t('Where to start') },
    { id: 'civitai', label: 'Civitai' },
    { id: 'huggingface', label: 'Hugging Face' },
    { id: 'downloads', label: t('Downloads'), count: running },
    { id: 'updates', label: t('Updates'), count: newer },
  ]
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div role="tablist" aria-label={t('Catalog')} className="flex h-10 shrink-0 items-end gap-1 border-b px-3">
        {tabs.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              '-mb-px flex h-9 items-center gap-1.5 border-b-2 px-3 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
              tab === id ? 'border-chosen font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
            {!!count && <span className="rounded-full bg-secondary px-1.5 text-2xs tabular-nums">{count}</span>}
          </button>
        ))}
      </div>
      {seen.includes('civitai') && (
        <div className={cn('flex min-h-0 flex-1', tab !== 'civitai' && 'hidden')}>
          <CivitaiSearch index={index} pick={pick} onPick={setPick} />
        </div>
      )}
      {seen.includes('huggingface') && (
        <div className={cn('flex min-h-0 flex-1', tab !== 'huggingface' && 'hidden')}>
          <HubStation asked={purpose} />
        </div>
      )}
      {tab === 'start' && (
        <section aria-label={t('Where to start')} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto flex max-w-[1500px] flex-col gap-4">
            <p className="text-sm text-muted-foreground">{t('Models to make pictures with, one for each kind of work. Each is ready to use once downloaded: its settings are filled in by themselves.')}</p>
            <TourHint steps={['model']} inline />
            <KitsTogether ids={STARTER_KITS} />
            <StarterCards tall />
          </div>
        </section>
      )}
      {tab === 'downloads' && (
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="max-w-3xl">
            <DownloadsPart />
          </div>
        </div>
      )}
      {tab === 'updates' && (
        <UpdatesView
          index={index}
          open={(id, version) => {
            setPick({ id, version })
            setTab('civitai')
          }}
        />
      )}
    </div>
  )
}
