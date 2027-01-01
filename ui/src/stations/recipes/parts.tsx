import { useEffect, useState, type ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { Message } from '@/components/Shell'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/* What the windows of an opened recipe and of one handed over share. */

const FRAME = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'

/** The frame of these windows: a title, the picture at the left where there is one, what is said at the right, the buttons below. */
export function RecipeWindow({ title, about, left, children, foot, onClose }: { title: string; about: string; left?: ReactNode; children: ReactNode; foot: ReactNode; onClose: () => void }) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className={cn('fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-card shadow-lg outline-none', left ? 'h-[760px] w-[1040px]' : 'w-[720px]')}
        >
          <div className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-4">
            <Dialog.Title className="shrink-0 text-md font-bold">{title}</Dialog.Title>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={about}>{about}</span>
            <Dialog.Close className={cn('flex shrink-0 items-center gap-2 rounded px-1 text-xs text-muted-foreground hover:text-foreground', FRAME)}>
              <kbd className="flex h-5 min-w-5 items-center justify-center rounded-[4px] border border-input px-1 font-sans">{t('Esc')}</kbd>
              {t('Close')}</Dialog.Close>
          </div>
          <div className="relative flex min-h-0 flex-1">
            {left && <div className="flex w-[340px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-border p-4 max-[999px]:w-60 max-[999px]:p-3">{left}</div>}
            <div className="scroll-thin flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{children}</div>
            <Message />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-3">{foot}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** An example; one its author marked as not for everyone is blurred until it is asked for. */
export function ExamplePicture({ src, adult, className }: { src: string; adult?: boolean; className?: string }) {
  const [shown, setShown] = useState(!adult)
  useEffect(() => setShown(!adult), [src, adult])
  return (
    <div className={cn('relative flex min-h-0 items-center justify-center overflow-hidden rounded-md bg-background', className)}>
      <img src={src} alt={t('The author’s example')} loading="lazy" decoding="async" draggable={false} className={cn('max-h-full max-w-full object-contain', !shown && 'blur-2xl')} />
      {!shown && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-overlay/70 p-3 text-center text-xs text-on-overlay">
          {t('The author marked it as 18+')}
          <Button size="sm" variant="outline" className="text-foreground" onClick={() => setShown(true)}>
            {t('Show the example')}</Button>
        </div>
      )}
    </div>
  )
}

/** A link to a page of a site, opened in the browser. */
export function PageLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn('inline-flex min-w-0 items-center gap-1 rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground', FRAME)}>
      <span className="truncate">{children}</span>
      <ExternalLink className="size-3 shrink-0" aria-hidden />
    </a>
  )
}
