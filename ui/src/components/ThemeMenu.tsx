import { useEffect, useState } from 'react'
import { Check, Palette } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { applyTheme, chooseTheme, storedChoice, type Theme } from '@/lib/theme'
import { cn } from '@/lib/utils'

const BUILT_IN: [string, string][] = [
  ['system', 'Like the system'],
  ['dark', 'Dark'],
  ['light', 'Light'],
]

/** The theme of the page, chosen in the top bar: the built-in ones and those made by others. */
export function ThemeMenu() {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState(storedChoice)
  const [themes, setThemes] = useState<Theme[]>([])
  const [folder, setFolder] = useState('')

  const load = () =>
    api
      .themes()
      .then((answer) => {
        setThemes(answer.themes)
        setFolder(answer.folder)
        // A theme of one's own changed on disk since it was chosen: the page takes it as it is now.
        const now = storedChoice()
        const own = answer.themes.find((theme) => `own:${theme.id}` === now)
        if (own) chooseTheme(now, own)
      })
      .catch(() => undefined)

  // Once at the start, for a theme of one's own kept from before.
  useEffect(() => {
    if (storedChoice().startsWith('own:')) void load()
  }, [])

  const pick = (next: string, own?: Theme) => {
    setOpen(false)
    setChoice(next)
    chooseTheme(next, own ?? null)
  }
  const row = (id: string, label: string, own?: Theme) => (
    <button
      key={id}
      type="button"
      role="menuitemradio"
      aria-checked={choice === id}
      onClick={() => pick(id, own)}
      className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <Check className={cn('size-3.5 shrink-0', choice !== id && 'invisible')} aria-hidden />
      <span className="min-w-0 flex-1">
        {label}
        {own?.from && <span className="block truncate text-[11px] text-muted-foreground">from {own.from}</span>}
      </span>
      {own && (
        <span aria-hidden className="flex shrink-0 gap-0.5">
          {['background', 'primary', 'foreground'].map((name) => (
            <span key={name} className="size-2.5 rounded-full ring-1 ring-border" style={{ background: own.tokens[name] ? `hsl(${own.tokens[name]})` : 'transparent' }} />
          ))}
        </span>
      )}
    </button>
  )
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void load()
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="Theme"
          title="The theme of the page"
          className={cn(
            'ml-2 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
            open && 'bg-accent text-foreground',
          )}
        >
          <Palette className="size-4" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label="Theme"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 flex w-64 flex-col rounded-lg border bg-card p-1 shadow-lg outline-none"
        >
          {BUILT_IN.map(([id, label]) => row(id, label))}
          {themes.length > 0 && <span aria-hidden className="my-1 h-px bg-border" />}
          {themes.map((theme) => row(`own:${theme.id}`, theme.name, theme))}
          <p className="px-2 pb-1 pt-2 text-[11px] leading-snug text-muted-foreground">
            A theme of your own is a .json file of colours{folder ? ` in ${folder}` : ''}, or in an add-on’s themes folder.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The theme kept from before, put on before the page is drawn. */
export function startTheme() {
  applyTheme(storedChoice())
}
