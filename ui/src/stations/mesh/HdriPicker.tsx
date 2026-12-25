import { useEffect, useState } from 'react'
import { Popover } from 'radix-ui'
import { Search, Sun } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { HdriItem } from '@/types'

import { CHIP, chipLook } from '../civitai/CivitaiStation'

/* Poly Haven's HDRIs: its list to choose from, one fetched at 1k or 2k into the data
 * folder's hdri, and used to light the model. Its terms ask for the credit below the list. */

export const POLY_HAVEN = 'https://polyhaven.com'
const KINDS = [
  { value: '', label: t('All') },
  { value: 'outdoor', label: t('Outdoor') },
  { value: 'indoor', label: t('Indoor') },
  { value: 'studio', label: t('Studio') },
  { value: 'skies', label: t('Skies') },
  { value: 'night', label: t('Night') },
]
const thumb = (id: string) => `https://cdn.polyhaven.com/asset_img/thumbs/${encodeURIComponent(id)}.png?width=256&height=128`

export function PoweredBy() {
  return (
    <a href={POLY_HAVEN} target="_blank" rel="noreferrer" className="text-2xs text-muted-foreground underline-offset-2 hover:underline">
      {t('Powered by Poly Haven')}</a>
  )
}

/** "More light…": the list, each HDRI fetched at a size or, once there, chosen. */
export function HdriPicker({ onChoose }: { onChoose: (file: string) => void }) {
  const [open, setOpen] = useState(false)
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [kind, setKind] = useState('')
  const [items, setItems] = useState<HdriItem[] | null>(null)
  const [total, setTotal] = useState(0)
  const [problem, setProblem] = useState('')
  const [nonce, setNonce] = useState(0)
  const jobs = useStore((state) => state.downloads)

  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(words.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [words])

  useEffect(() => {
    if (!open) return
    const control = new AbortController()
    setProblem('')
    api
      .hdriCatalog({ q: asked, category: kind }, control.signal)
      .then((found) => {
        setItems(found.hdris)
        setTotal(found.total)
      })
      .catch((error: Error) => !control.signal.aborted && (setItems([]), setProblem(error.message)))
    return () => control.abort()
  }, [open, asked, kind, nonce])

  const coming = (id: string, size: string) =>
    jobs.some((job) => job.kind === 'hdris' && job.model === id && job.remote === size && (job.state === 'waiting' || job.state === 'running'))
  const anyComing = jobs.some((job) => job.kind === 'hdris' && (job.state === 'waiting' || job.state === 'running'))
  useEffect(() => {
    if (!anyComing) return
    const timer = window.setInterval(() => void useStore.getState().readDownloads(), 1000)
    return () => {
      window.clearInterval(timer)
      setNonce((count) => count + 1)
    }
  }, [anyComing])

  const take = async (item: HdriItem, size: string) => {
    const file = `${item.id}_${size}.hdr`
    if (item.fetched.includes(size)) {
      onChoose(file)
      setOpen(false)
      return
    }
    try {
      await api.fetchHdri(item.id, size)
      useStore.setState({ error: '' })
    } catch (error) {
      useStore.setState({ error: (error as Error).message })
    }
    await useStore.getState().readDownloads()
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="outline" title={t('More light…')}>
          <Sun className="xl:hidden" aria-hidden />
          <span className="max-xl:sr-only">{t('More light…')}</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content data-keeps-panels side="bottom" align="start" sideOffset={8} aria-label={t('HDRIs from Poly Haven')}
          className="z-50 flex max-h-[70vh] w-[560px] flex-col gap-2 rounded-lg border bg-card p-3 text-xs shadow-lg outline-none">
          <p className="text-muted-foreground">
            {t('A photo of a whole place, all around, that lights the model as that place would. Free (CC0); 1k is enough for light, 2k shows the place sharper behind the model.')}</p>
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input type="search" aria-label={t('Search HDRIs')} placeholder={t('Search HDRIs')} value={words} onChange={(event) => setWords(event.target.value)}
              className="h-[30px] w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" />
          </label>
          <div role="group" aria-label={t('Kind of place')} className="flex flex-wrap gap-1.5">
            {KINDS.map((one) => (
              <button key={one.value} type="button" aria-pressed={kind === one.value} onClick={() => setKind(one.value)} className={cn(CHIP, chipLook(kind === one.value))}>
                {one.label}
              </button>
            ))}
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
            {problem ? (
              <p className="text-destructive">{problem}</p>
            ) : items === null ? (
              <p className="text-muted-foreground">{t('Reading the list…')}</p>
            ) : items.length === 0 ? (
              <p className="text-muted-foreground">{t('No HDRI matches.')}</p>
            ) : (
              <ul aria-label={t('HDRIs')} className="grid grid-cols-3 gap-2">
                {items.map((item) => (
                  <li key={item.id} aria-label={item.name} className="flex flex-col gap-1">
                    <img src={thumb(item.id)} alt="" loading="lazy" className="aspect-[2/1] w-full rounded-md border bg-muted object-cover" />
                    <span className="truncate">{item.name}</span>
                    <div className="flex gap-1">
                      {['1k', '2k'].map((size) => (
                        <Button key={size} size="sm" variant={item.fetched.includes(size) ? 'secondary' : 'outline'} className="h-6 flex-1 px-1 text-2xs"
                          disabled={coming(item.id, size)} onClick={() => void take(item, size)}
                          title={item.fetched.includes(size) ? t('Light the model with it') : t('Fetch it')}>
                          {coming(item.id, size) ? '…' : item.fetched.includes(size) ? t('Use {0}', size) : size}
                        </Button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">{items && total > items.length ? t('The first {0} of {1}', items.length, total) : ''}</span>
            <PoweredBy />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
