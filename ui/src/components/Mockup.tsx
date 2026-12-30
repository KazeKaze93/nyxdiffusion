import { useEffect, useState } from 'react'
import { Dialog } from 'radix-ui'
import { X } from 'lucide-react'

import { api } from '@/api'
import { Button } from '@/components/ui/button'
import { DISABLED } from '@/components/Shell'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { MockupTemplate } from '@/types'
import { t } from '@/lib/i18n'
import { keepSaved } from '@/lib/savedFrom'

/** The picture put on a mock-up template (a poster on a wall, a phone, a book) with the
 *  template's perspective and light, shown and saved as a PNG. Templates of add-ons that are on
 *  are offered beside the app's own. */
export function Mockup({ id, row, onDone }: { id: string; row: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false)
  const [templates, setTemplates] = useState<MockupTemplate[]>([])
  const [chosen, setChosen] = useState<string | null>(null)
  const [made, setMade] = useState<{ template: string; url: string; blob: Blob } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    api
      .mockups()
      .then((answer) => {
        setTemplates(answer.templates)
        setChosen((was) => (was && answer.templates.some((one) => one.id === was) ? was : (answer.templates[0]?.id ?? null)))
      })
      .catch((error) => useStore.setState({ error: error instanceof Error ? error.message : String(error) }))
  }, [open])

  // The picture on the chosen template, made anew when the choice changes.
  useEffect(() => {
    if (!open || !chosen) return
    let gone = false
    setBusy(true)
    api
      .mockup(id, chosen)
      .then((blob) => {
        if (gone) return
        setMade((was) => {
          if (was) URL.revokeObjectURL(was.url)
          return { template: chosen, url: URL.createObjectURL(blob), blob }
        })
      })
      .catch((error) => !gone && useStore.setState({ error: error instanceof Error ? error.message : String(error) }))
      .finally(() => !gone && setBusy(false))
    return () => {
      gone = true
    }
  }, [open, chosen, id])

  const close = () => {
    setOpen(false)
    setMade((was) => {
      if (was) URL.revokeObjectURL(was.url)
      return null
    })
    onDone?.()
  }
  const save = () => {
    if (!made) return
    const link = document.createElement('a')
    link.href = made.url
    link.download = `${id}-${made.template.replace(/[^a-z0-9-]+/gi, '-')}.png`
    void keepSaved(made.blob, id, link.download, 'mockup')
    link.click()
  }
  const name = templates.find((one) => one.id === chosen)?.name ?? ''

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={t('The picture on a poster, a framed print, a phone or a book, with their perspective and light')} className={row}>
        {t('Put on a mock-up…')}</button>
      <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
          <Dialog.Content
            data-keeps-panels
            aria-describedby={undefined}
            className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[900px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
          >
            <div className="flex items-center gap-2">
              <Dialog.Title className="flex-1 text-md font-bold">{t('Put on a mock-up')}</Dialog.Title>
              <Dialog.Close aria-label={t('Close')} className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                <X className="size-4" aria-hidden />
              </Dialog.Close>
            </div>
            <div className="flex min-h-0 gap-4">
              <div className="scroll-thin flex w-[180px] shrink-0 flex-col gap-2 overflow-y-auto">
                {templates.map((one) => (
                  <button
                    key={one.id}
                    type="button"
                    aria-pressed={chosen === one.id}
                    onClick={() => setChosen(one.id)}
                    className={cn(
                      'flex flex-col gap-1 rounded-md p-1 text-left text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
                      chosen === one.id ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <img src={api.mockupThumbUrl(one.id)} alt="" className="aspect-[4/3] w-full rounded-[4px] object-cover" />
                    <span className="truncate">{one.name}</span>
                    {one.from && <span className="truncate text-2xs text-muted-foreground">{t('from')}{' '}{one.from}</span>}
                  </button>
                ))}
              </div>
              <div className="flex min-h-[360px] min-w-0 flex-1 items-center justify-center rounded-md bg-[hsl(var(--canvas))]">
                {made ? (
                  <img src={made.url} alt={name} className={cn('max-h-[66vh] max-w-full object-contain', busy && 'opacity-60')} />
                ) : (
                  <span className="text-xs text-muted-foreground">{busy ? t('Putting it on…') : t('Choose a template')}</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <p className="flex-1 text-xs text-muted-foreground">
                {t('The centre of the picture is cropped to fit the template. More templates come in add-ons (their mockups folder).')}</p>
              <Button className={cn('h-9', DISABLED)} disabled={!made || busy || made.template !== chosen} onClick={save}>
                {t('Save the mock-up')}</Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
