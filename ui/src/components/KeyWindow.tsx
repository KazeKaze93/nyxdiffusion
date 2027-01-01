import { useState } from 'react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { t } from '@/lib/i18n'
import { useKeyAsk, type Needs } from '@/lib/keyAsk'
import { KeySteps, ModelStep } from '@/stations/civitai/KeyButton'

/** Over whatever asked for a download: what its site wants, where to get it, and the download goes on. */
export function KeyWindow() {
  const { needs, said, busy, answer } = useKeyAsk()
  /** The refusal another token is given for; a later one is a new question. */
  const [other, setAnother] = useState<Needs | null>(null)
  const another = other === needs
  if (!needs) return null
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && answer(false)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          className="scroll-thin fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[440px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-4 text-sm shadow-lg outline-none"
        >
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-md font-bold [overflow-wrap:anywhere]">
              {needs.why === 'access' ? t('{0}: its terms have to be accepted', needs.name) : needs.site === 'civitai' ? t('{0}: a Civitai key is needed', needs.name) : t('{0}: a Hugging Face token is needed', needs.name)}
            </Dialog.Title>
            <p role="alert" className="text-xs leading-snug text-muted-foreground">{said}</p>
          </div>
          {needs.why === 'access' && !another ? (
            <>
              <ol><ModelStep page={needs.page} at={1} /></ol>
              <p className="text-xs leading-snug text-muted-foreground">{t('If they are accepted already, the token may not be allowed to read such models: make one of the type “Read” and give it here.')}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => setAnother(needs)}>{t('Another token')}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => answer(false)}>{t('Cancel')}</Button>
                <Button busy={busy} onClick={() => answer(true)}>{t('Accepted, download')}</Button>
              </div>
            </>
          ) : (
            <KeySteps of={needs.site} model={needs.why === 'key' ? needs.page : ''} save={t('Save and download')} busy={busy} onKept={() => answer(true)} onCancel={() => !busy && answer(false)} />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
