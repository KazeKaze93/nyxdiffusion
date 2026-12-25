import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Dices, ImagePlus, ListChecks, Shuffle } from 'lucide-react'
import { Dialog, DropdownMenu } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { ToggleGroup } from '@/components/ui/controls'
import { categoryName } from '@/lib/category'
import { t } from '@/lib/i18n'
import { packName } from '@/lib/packName'
import { cardTitle, drawFrom, packWord } from '@/lib/tokens'

/** A category whose menu is asked for: in which pack ('' for all), and where on the page. */
export interface CategoryAsk {
  category: string
  source: string
  /** Asked for among the favourites: its previews are those of the favourites. */
  favourites?: boolean
  x: number
  y: number
}

const ROW = 'flex cursor-default select-none items-start gap-2.5 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-accent'

/** What Style Grid has on a category, on the right button: a random style of it for each picture,
 * the same without repeats, a random one of some, and the previews that are missing. */
export function CategoryMenu({
  ask,
  count,
  holds,
  onClose,
  onToken,
  onPick,
  onPreviews,
}: {
  ask: CategoryAsk | null
  /** How many styles a random one is drawn from: those of the pack, or of all packs together. */
  count: number
  /** Whether the prompt has this token. */
  holds: (token: string) => boolean
  onClose: () => void
  /** Put a token into the prompt, or take it out. */
  onToken: (token: string) => void
  onPick: (ask: CategoryAsk) => void
  onPreviews: (ask: CategoryAsk) => void
}) {
  const category = ask ? drawFrom(ask.category, ask.source) : ''
  const token = (kind: 'sg' | 'sgd', icon: ReactNode, label: string, note: string) => {
    const text = `{${kind}:${category}}`
    const there = holds(text)
    return (
      <DropdownMenu.CheckboxItem className={ROW} checked={there} title={text} onSelect={() => onToken(text)}>
        <span aria-hidden className="mt-0.5 shrink-0 text-muted-foreground [&>svg]:size-4">
          {icon}
        </span>
        <span className="min-w-0">
          <span className="block">{there ? t('Remove: {0}', label) : label}</span>
          <span className="block text-xs text-muted-foreground">{note}</span>
        </span>
      </DropdownMenu.CheckboxItem>
    )
  }
  return (
    <DropdownMenu.Root key={ask ? `${ask.category}:${ask.x}:${ask.y}` : 'none'} open={!!ask} onOpenChange={(open) => !open && onClose()}>
      <DropdownMenu.Trigger asChild>
        <span aria-hidden className="pointer-events-none fixed size-0" style={{ left: ask?.x ?? 0, top: ask?.y ?? 0 }} />
      </DropdownMenu.Trigger>
      {ask && (
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            aria-label={categoryName(ask.category)}
            align="start"
            sideOffset={2}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="z-50 flex w-72 flex-col rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none"
          >
            {token('sg', <Dices />, t('Random style per image'), ask.source && packWord(ask.source) ? t('One of {0} {0|style|styles} of {1}, drawn anew for each picture', count, packName(ask.source)) : t('One of {0} {0|style|styles} of all packs, drawn anew for each picture', count))}
            {token('sgd', <Shuffle />, t('Random without repeats'), t('Every style is used once before any comes again'))}
            <DropdownMenu.Item className={ROW} onSelect={() => onPick(ask)}>
              <ListChecks aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {t('Random of chosen styles…')}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border" />
            <DropdownMenu.Item className={ROW} onSelect={() => onPreviews(ask)}>
              <ImagePlus aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {t('Make previews…')}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      )}
    </DropdownMenu.Root>
  )
}

/** Choose some styles of a category: each picture then draws one of them, {sg:category:One,Two}. */
export function PickStyles({ ask, read, onClose, onToken }: { ask: CategoryAsk | null; read: (ask: CategoryAsk) => Promise<string[]>; onClose: () => void; onToken: (token: string) => void }) {
  const category = ask?.category ?? ''
  const [names, setNames] = useState<string[] | null>(null)
  const [failed, setFailed] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<'sg' | 'sgd'>('sg')
  useEffect(() => {
    setKind('sg')
    setNames(null)
    setChosen([])
    setQuery('')
    setFailed('')
    if (!ask) return
    let live = true
    read(ask).then(
      (found) => {
        if (!live) return
        // A slice names what follows CATEGORY_, and a comma would cut the name in two.
        const start = `${category}_`.toLowerCase()
        setNames([...new Set(found.filter((name) => name.toLowerCase().startsWith(start) && !/[,{}:]/.test(name)))].sort((a, b) => a.localeCompare(b)))
      },
      (error: Error) => live && setFailed(error.message),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask])
  const shown = useMemo(() => {
    const wanted = query.trim().toLowerCase()
    return (names ?? []).filter((name) => !wanted || cardTitle(name).toLowerCase().includes(wanted) || name.toLowerCase().includes(wanted))
  }, [names, query])
  return (
    <Dialog.Root open={!!ask} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[min(640px,calc(100vh-48px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <Dialog.Title className="text-base font-semibold">{t('Random of chosen styles · {0}', [categoryName(category || 'x'), ask?.source && packName(ask.source)].filter(Boolean).join(' · '))}</Dialog.Title>
          <ToggleGroup
            label={t('How the style is drawn')}
            className="self-start"
            value={kind}
            onValueChange={setKind}
            items={[
              { value: 'sg', label: t('Random') },
              { value: 'sgd', label: t('Without repeats') },
            ]}
          />
          <p className="text-sm text-muted-foreground">{kind === 'sg' ? t('Each picture draws one of the styles marked here.') : t('Every style is used once before any comes again')}</p>
          <input
            type="search"
            aria-label={t('Find a style')}
            placeholder={t('Find a style')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          />
          <div className="scroll-thin grid min-h-[120px] flex-1 grid-cols-2 content-start gap-x-3 overflow-y-auto">
            {failed && <p className="col-span-2 text-sm text-destructive">{failed}</p>}
            {names && !shown.length && <p className="col-span-2 py-4 text-center text-sm text-muted-foreground">{t('No style matches.')}</p>}
            {shown.map((name) => (
              <label key={name} className="flex min-w-0 items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent">
                <input
                  type="checkbox"
                  checked={chosen.includes(name)}
                  onChange={(event) => setChosen((now) => (event.target.checked ? [...now, name] : now.filter((one) => one !== name)))}
                />
                <span className="truncate" title={name}>
                  {cardTitle(name)}
                </span>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs tabular-nums text-muted-foreground">{t('{0} chosen', chosen.length)}</span>
            <Button variant="ghost" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button
              disabled={!chosen.length}
              onClick={() => {
                onToken(`{${kind}:${drawFrom(category, ask?.source ?? '')}:${chosen.map((name) => name.slice(category.length + 1)).join(',')}}`)
                onClose()
              }}
            >
              {t('Add to the prompt')}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
