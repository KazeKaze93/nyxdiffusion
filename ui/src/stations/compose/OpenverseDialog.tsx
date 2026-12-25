import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Check, ImageOff, Plus, Search, X } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { OpenversePicture, ReferenceCard } from '@/types'

/* Reference pictures found on Openverse (ROADMAP 3a): openly licensed pictures searched by
 * words, one kept as a reference card with who made it and its licence. Openverse's terms ask
 * an app to say it is made using Openverse and is not endorsed or certified by it. */

const TILES = { gridTemplateColumns: 'repeat(auto-fill, minmax(min(190px, 100%), 1fr))' }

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
    // The creator's name gives way, the licence always shows.
    <span className={cn('flex min-w-0 gap-1 whitespace-nowrap text-2xs leading-tight text-muted-foreground', className)} title={source.attribution}>
      {source.landing ? (
        <a href={source.landing} target="_blank" rel="noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline">
          {source.creator || t('Unknown')}</a>
      ) : (
        <span className="min-w-0 truncate">{source.creator || t('Unknown')}</span>
      )}
      <span aria-hidden>·</span>
      {source.licenseUrl ? (
        <a href={source.licenseUrl} target="_blank" rel="noreferrer" className="shrink-0 underline-offset-2 hover:underline">
          {licence}</a>
      ) : (
        <span className="shrink-0">{licence}</span>
      )}
    </span>
  )
}

/** A found picture's thumbnail, by way of the app's server (Openverse turns a browser away). It
 * is asked for once more by itself; then a quiet tile says so, with a button to try again. */
function Thumb({ picture }: { picture: OpenversePicture }) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const later = useRef(0)
  useEffect(() => () => window.clearTimeout(later.current), [])
  return (
    <div data-thumb={state} className="relative aspect-[4/3] w-full overflow-hidden rounded-md border bg-muted">
      {state === 'loading' && <span aria-hidden className="absolute inset-0 animate-pulse bg-accent" />}
      {state === 'failed' ? (
        <div className="flex size-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
          <ImageOff className="size-5" aria-hidden />
          {t('No preview')}
          <button
            type="button"
            onClick={() => {
              setAttempt(attempt + 1)
              setState('loading')
            }}
            className="rounded-md border border-input px-2 py-0.5 text-foreground outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            {t('Try again')}</button>
        </div>
      ) : (
        <img
          key={attempt}
          src={api.openverseThumb(picture.id, attempt)}
          alt=""
          loading="lazy"
          className={cn('size-full object-cover', state === 'loading' && 'opacity-0')}
          onLoad={() => setState('ready')}
          onError={() => {
            // A site that had too much asked of it at once answers a moment later.
            if (attempt === 0) later.current = window.setTimeout(() => setAttempt(1), 1000)
            else setState('failed')
          }}
        />
      )}
    </div>
  )
}

export function OpenverseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [words, setWords] = useState('')
  const [asked, setAsked] = useState('')
  const [page, setPage] = useState(1)
  const [found, setFound] = useState<{ pictures: OpenversePicture[]; pages: number; count: number } | null>(null)
  const [problem, setProblem] = useState('')
  const [again, setAgain] = useState(0)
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
    // The tiles of the last page do not stay for the next one.
    setFound(null)
    api
      .openverseSearch({ q: asked, page: String(page) }, control.signal)
      .then(setFound)
      .catch((error: Error) => !control.signal.aborted && (setFound(null), setProblem(error.message)))
    return () => control.abort()
  }, [open, asked, page, again])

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
          className="fixed left-1/2 top-1/2 z-50 flex h-[calc(100vh-96px)] w-[1040px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-[10px] border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-center gap-3">
            <Dialog.Title className="mr-auto text-md font-bold">{t('Reference images from Openverse')}</Dialog.Title>
            <Dialog.Close
              aria-label={t('Close')}
              title={t('Close')}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </div>
          <p className="text-xs leading-snug text-muted-foreground">
            {t('Openly licensed pictures from Flickr, Wikimedia and other sites, only those whose licence lets them be changed and used for anything. The reference image keeps who made the picture and its licence; give them credit where the licence asks for it.')}</p>
            <label className="relative block w-full shrink-0">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input type="search" autoFocus aria-label={t('Search Openverse')} placeholder={t('What should the picture show?')} value={words}
                onChange={(event) => setWords(event.target.value)}
                className="h-10 w-full rounded-md border border-input bg-transparent pl-9 pr-3 text-sm outline-none placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring" />
            </label>
          {problem && (
            <p role="alert" className="flex shrink-0 items-center gap-2 text-xs text-destructive">
              {problem}
              {found === null && <Button size="sm" variant="outline" className="h-7 text-foreground" onClick={() => setAgain(again + 1)}>{t('Try again')}</Button>}
            </p>
          )}
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {!asked ? (
              <p className="text-xs text-muted-foreground">{t('Say what to look for.')}</p>
            ) : found === null ? (
              !problem && (
                <>
                  <p role="status" className="mb-2 text-xs text-muted-foreground">{t('Searching Openverse…')}</p>
                  <div aria-hidden className="grid gap-3" style={TILES}>
                    {Array.from({ length: 8 }, (_, index) => <span key={index} className="aspect-[4/3] animate-pulse rounded-md bg-muted" />)}
                  </div>
                </>
              )
            ) : found.pictures.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('Nothing on Openverse matches.')}</p>
            ) : (
              <ul aria-label={t('Pictures on Openverse')} className="grid gap-3" style={TILES}>
                {found.pictures.map((picture) => {
                  const kept = taken.includes(picture.id)
                  return (
                    <li key={picture.id} aria-label={picture.title || t('Picture')} className="flex min-w-0 flex-col gap-1">
                      <Thumb picture={picture} />
                      <span className="truncate text-xs">{picture.title || t('Picture')}</span>
                      <span className="flex min-w-0 gap-1 whitespace-nowrap text-2xs text-muted-foreground">
                        <span className="min-w-0 truncate">{picture.creator || t('Unknown')}</span>
                        <span aria-hidden>·</span>
                        <span className="shrink-0">{licenceName(picture.license, picture.licenseVersion)}</span>
                      </span>
                      <Button size="sm" variant={kept ? 'secondary' : 'outline'} className="mt-auto h-7 w-full min-w-0 gap-1 text-xs" disabled={kept || taking === picture.id}
                        title={t('Add to the reference images')} onClick={() => void take(picture)}>
                        {kept ? <Check className="size-3.5" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
                        {kept ? t('Added') : taking === picture.id ? t('Adding…') : t('Add')}</Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-2xs text-muted-foreground">{t('Made using Openverse; not endorsed or certified by Openverse.')}</span>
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
