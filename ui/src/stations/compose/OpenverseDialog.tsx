import { useEffect, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Search } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { OpenversePicture, ReferenceCard } from '@/types'

/* Reference pictures found on Openverse (ROADMAP 3a): openly licensed pictures searched by
 * words, one kept as a reference card with who made it and its licence. Openverse's terms ask
 * an app to say it is made using Openverse and is not endorsed or certified by it. */

/** "CC BY 2.0", "CC0", "Public domain". */
export function licenceName(licence: string, version: string) {
  if (licence === 'cc0') return 'CC0'
  if (licence === 'pdm') return t('Public domain')
  return `CC ${licence.toUpperCase()}${version ? ` ${version}` : ''}`
}

/** Who made a found card's picture and its licence, linked to where it came from. */
export function Attribution({ card, className }: { card: ReferenceCard; className?: string }) {
  const source = card.source
  if (!source) return null
  const licence = licenceName(source.license, source.licenseVersion)
  return (
    <span className={cn('block truncate text-[10px] leading-tight text-muted-foreground', className)} title={source.attribution}>
      {source.landing ? (
        <a href={source.landing} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
          {source.creator || t('Unknown')}</a>
      ) : (
        source.creator || t('Unknown')
      )}
      {' · '}
      {source.licenseUrl ? (
        <a href={source.licenseUrl} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
          {licence}</a>
      ) : (
        licence
      )}
    </span>
  )
}

export function OpenverseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [commercial, setCommercial] = useState(false)
  const [page, setPage] = useState(1)
  const [found, setFound] = useState<{ pictures: OpenversePicture[]; pages: number; count: number } | null>(null)
  const [problem, setProblem] = useState('')
  const [taking, setTaking] = useState('')
  const [taken, setTaken] = useState<string[]>([])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAsked(words.trim())
      setPage(1)
    }, 500)
    return () => window.clearTimeout(timer)
  }, [words])

  useEffect(() => {
    if (!open || !asked) {
      setFound(null)
      return
    }
    const control = new AbortController()
    setProblem('')
    api
      .openverseSearch({ q: asked, page: String(page), use: commercial ? 'commercial' : 'change' }, control.signal)
      .then(setFound)
      .catch((error: Error) => !control.signal.aborted && (setFound(null), setProblem(error.message)))
    return () => control.abort()
  }, [open, asked, page, commercial])

  const take = async (picture: OpenversePicture) => {
    setTaking(picture.id)
    setProblem('')
    try {
      const answer = await api.openverseTake(picture.id)
      useStore.setState({ refCards: answer.cards })
      setTaken((was) => [...was, picture.id])
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setTaking('')
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.6)]" />
        <Dialog.Content
          aria-describedby={undefined}
          onKeyDown={(event) => event.stopPropagation()}
          className="fixed left-1/2 top-1/2 z-50 flex h-[calc(100vh-96px)] w-[880px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-[15px] font-bold">{t('Reference pictures from Openverse')}</Dialog.Title>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('Openly licensed pictures from Flickr, Wikimedia and other sites, only those whose licence lets them be changed. The card keeps who made the picture and its licence; give them credit where the licence asks for it.')}</p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="relative block w-80">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input type="search" autoFocus aria-label={t('Search Openverse')} placeholder={t('What should the picture show?')} value={words}
                onChange={(event) => setWords(event.target.value)}
                className="h-8 w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60" />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Switch checked={commercial} onCheckedChange={(on) => (setCommercial(on), setPage(1))} aria-label={t('Only pictures that may also be sold')} />
              {t('Only pictures that may also be sold')}</label>
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
            {problem && <p className="mb-2 text-xs text-destructive">{problem}</p>}
            {!asked ? (
              <p className="text-xs text-muted-foreground">{t('Say what to look for.')}</p>
            ) : found === null ? (
              !problem && <p className="text-xs text-muted-foreground">{t('Searching Openverse…')}</p>
            ) : found.pictures.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('Nothing on Openverse matches.')}</p>
            ) : (
              <ul aria-label={t('Pictures on Openverse')} className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                {found.pictures.map((picture) => {
                  const kept = taken.includes(picture.id)
                  return (
                    <li key={picture.id} aria-label={picture.title || t('Picture')} className="flex flex-col gap-1">
                      <img src={picture.thumbnail || picture.url} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-md border bg-muted object-cover" />
                      <span className="truncate text-xs">{picture.title || t('Picture')}</span>
                      <span className="truncate text-[10px] text-muted-foreground">
                        {picture.creator || t('Unknown')} · {licenceName(picture.license, picture.licenseVersion)}</span>
                      <Button size="sm" variant={kept ? 'secondary' : 'outline'} className="h-7 text-xs" disabled={kept || taking === picture.id}
                        onClick={() => void take(picture)}>
                        {kept ? t('Kept as a card') : taking === picture.id ? t('Taking…') : t('Keep as a reference card')}</Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">{t('Made using Openverse; not endorsed or certified by Openverse.')}</span>
            {found && found.pages > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <Button size="sm" variant="outline" className="h-7" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Back')}</Button>
                <span className="tabular-nums">{t('Page {0} of {1}', page, found.pages)}</span>
                <Button size="sm" variant="outline" className="h-7" disabled={page >= found.pages} onClick={() => setPage(page + 1)}>{t('Next')}</Button>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
