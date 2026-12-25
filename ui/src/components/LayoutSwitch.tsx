import { useEffect, useState } from 'react'
import { Check, LayoutDashboard } from 'lucide-react'
import { Popover } from 'radix-ui'

import { t } from '@/lib/i18n'
import { LAYOUTS, layoutOf, type LayoutName } from '@/lib/layout'
import { LAYOUT_WORDS, takeLayout } from '@/lib/takeLayout'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

const ROW = 'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** `Layout` at the foot of the rail, above Settings: the layouts of the page to change to at once. */
export function LayoutSwitch({ className }: { className: string }) {
  const [open, setOpen] = useState(false)
  const setup = useStore((state) => state.options?.setup)
  const saved = useStore((state) => state.savedSetups)
  const now = layoutOf(setup?.addonPins ? { ...setup, addonPins: undefined } : setup)
  useEffect(() => {
    if (open) void useStore.getState().loadSetups()
  }, [open])
  const row = (key: string, label: string, note: string, on: boolean, pick: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={on}
      className={ROW}
      onClick={() => {
        setOpen(false)
        pick()
      }}
    >
      <Check className={cn('mt-0.5 size-3.5 shrink-0', !on && 'invisible')} aria-hidden />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{label}</span>
        {note && <span className="line-clamp-2 block text-xs text-muted-foreground">{note}</span>}
      </span>
    </button>
  )
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t('Layouts')}
          title={t('Which stations and fields are shown: ready-made layouts and your own')}
          className={cn(className, open && 'bg-accent text-foreground')}
        >
          <LayoutDashboard className="size-[18px] shrink-0" aria-hidden />
          <span className="w-full leading-[14px]">{t('Layout')}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label={t('Layouts')}
          side="right"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="scroll-thin z-50 max-h-[calc(var(--radix-popover-content-available-height)-8px)] w-72 overflow-y-auto rounded-panel border bg-popover p-1 shadow-elevation-3 outline-none"
        >
          {(Object.keys(LAYOUTS) as LayoutName[]).map((name) => row(name, LAYOUT_WORDS[name][0], LAYOUT_WORDS[name][1], now === name, () => now !== name && takeLayout(name)))}
          {saved.length > 0 && <p className="mx-2 mt-1 border-t pb-0.5 pt-2 text-2xs text-muted-foreground">{t('Saved layouts')}</p>}
          {saved.map((one) => row(`saved:${one.id}`, one.name, one.note, false, () => void useStore.getState().useSetup(one.id)))}
          <div className="mt-1 border-t pt-1">
            <button
              type="button"
              className={cn(ROW, 'text-xs text-muted-foreground hover:text-foreground')}
              onClick={() => {
                setOpen(false)
                useStore.getState().showSettings('setups')
              }}
            >
              {t('Manage layouts')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
