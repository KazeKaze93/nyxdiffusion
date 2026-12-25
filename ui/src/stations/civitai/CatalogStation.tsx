import { useEffect, useState } from 'react'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiInstalled } from '@/types'

import { CivitaiSearch, useIndex } from './CivitaiStation'
import { HubStation } from './HubStation'
import { DownloadsPart, UpdatesView } from './LeftParts'

/* The Catalog: models from Civitai and Hugging Face, what is being downloaded, and newer versions
 * of what is here (critique 2026-12-22, items 24–35). The two searches stay as they were left
 * while another tab is on show. */

type Tab = 'civitai' | 'huggingface' | 'downloads' | 'updates'
const TAB_KEY = 'nyxdiffusion.models.source'

function storedTab(): Tab {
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
  const [pick, setPick] = useState<Pick | null>(null)
  const [updates, setUpdates] = useState<CivitaiInstalled[] | null>(null)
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
  // The key was asked for from elsewhere (a draft post): its row is on the Civitai tab.
  useEffect(() => {
    if (keyAsked) setTab('civitai')
  }, [keyAsked])
  const newer = updates?.filter((one) => one.update).length ?? 0
  const tabs: { id: Tab; label: string; count?: number }[] = [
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
          <HubStation />
        </div>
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
          updates={updates}
          onAnswer={setUpdates}
          open={(id, version) => {
            setPick({ id, version })
            setTab('civitai')
          }}
        />
      )}
    </div>
  )
}
