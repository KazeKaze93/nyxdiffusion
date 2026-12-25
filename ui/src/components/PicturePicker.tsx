import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { Input, ToggleGroup } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Picture } from '@/types'

const PAGE = 48

/** The version of a picture in work that is used further on: the last one made of it. */
export const latest = (picture: Picture) => picture.final || picture.id

function Tiles({ pictures, id, onPick }: { pictures: Picture[]; id: (picture: Picture) => string; onPick: (id: string) => void }) {
  return (
    <div className="scroll-thin max-h-72 overflow-y-auto p-0.5">
      <div className="grid grid-cols-5 gap-1.5">
        {pictures.map((picture) => (
          <button key={picture.id} type="button" onClick={() => onPick(id(picture))} aria-label={t('Seed {0}', String(picture.params.seed ?? ''))}
            className="aspect-square overflow-hidden rounded-md bg-muted outline-none hover:ring-2 hover:ring-ring/60 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
            <img src={api.imageUrl(id(picture), 'thumb')} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          </button>
        ))}
      </div>
    </div>
  )
}

function FromLibrary({ onPick }: { onPick: (id: string) => void }) {
  const [words, setWords] = useState('')
  const [found, setFound] = useState<Picture[] | null>(null)
  const [failed, setFailed] = useState('')
  const asking = useRef(0)
  useEffect(() => {
    const timer = setTimeout(() => {
      const mine = ++asking.current
      setFailed('')
      api.searchLibrary({ words, offset: 0, limit: PAGE }).then(
        (answer) => mine === asking.current && setFound(answer.pictures),
        (error: Error) => mine === asking.current && setFailed(error.message),
      )
    }, words ? 250 : 0)
    return () => clearTimeout(timer)
  }, [words])
  return (
    <>
      <Input type="search" aria-label={t('Search the library')} placeholder={t('Words of the prompt')} value={words} onChange={(event) => setWords(event.target.value)} />
      {failed ? <p role="alert" className="text-xs text-destructive">{failed}</p>
        : found && !found.length ? <p className="text-xs text-muted-foreground">{words ? t('Nothing in the library has these words.') : t('The library is empty.')}</p>
        : found && <Tiles pictures={found} id={(picture) => picture.id} onPick={onPick} />}
    </>
  )
}

/** A picture chosen from those in work or from the whole library, in a panel at the button. */
export function PicturePicker({ label, children, onPick }: { label: string; children: ReactNode; onPick: (id: string) => void }) {
  const tray = useStore((state) => state.tray)
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<'tray' | 'library'>('tray')
  const pick = (id: string) => {
    setOpen(false)
    onPick(id)
  }
  return (
    <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) setFrom(tray.length ? 'tray' : 'library') }}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={label} side="bottom" align="center" sideOffset={6} collisionPadding={8}
          className="z-50 flex w-80 flex-col gap-2 rounded-panel border bg-popover p-3 shadow-elevation-3 outline-none">
          <ToggleGroup label={t('Pictures from')} columns={2} value={from} onValueChange={setFrom}
            items={[{ value: 'tray', label: t('Tray') }, { value: 'library', label: t('Library') }]} />
          {from === 'library' ? <FromLibrary onPick={pick} />
            : tray.length ? <Tiles pictures={tray} id={latest} onPick={pick} />
            : <p className="text-xs text-muted-foreground">{t('Pick pictures in the results: they stay here, also after a restart.')}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
