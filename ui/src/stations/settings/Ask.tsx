import { useRef, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'

/** A question of Storage before files are moved or deleted. Enter and Escape both change nothing. */
export function Ask({ title, yes, destructive, busy, onYes, onClose, children }: {
  title: string
  yes: string
  destructive?: boolean
  busy: boolean
  onYes: () => void
  onClose: () => void
  children: ReactNode
}) {
  const keep = useRef<HTMLButtonElement>(null)
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          role="alertdialog"
          data-keeps-panels
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            keep.current?.focus()
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[480px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 text-sm shadow-lg outline-none"
        >
          <Dialog.Title className="text-md font-bold">{title}</Dialog.Title>
          {children}
          <div className="flex justify-end gap-2">
            <Button ref={keep} variant="outline" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
            <Button variant={destructive ? 'destructive' : 'default'} busy={busy} onClick={onYes}>{yes}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
