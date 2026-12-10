import { useState } from 'react'
import { Check, Languages } from 'lucide-react'
import { Popover } from 'radix-ui'

import { api } from '@/api'
import { chooseLanguage, storedLanguage, t, type Language } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The language of the page, chosen in the top bar: English and every translation there is.
 * A choice draws the page anew. */
export function LanguageMenu() {
  const [open, setOpen] = useState(false)
  const [languages, setLanguages] = useState<Language[]>([])
  const [folder, setFolder] = useState('')
  const now = storedLanguage()

  const row = (code: string, name: string, note?: string) => (
    <button
      key={code}
      type="button"
      role="menuitemradio"
      aria-checked={now === code}
      lang={code}
      onClick={() => {
        setOpen(false)
        if (code !== now) chooseLanguage(code)
      }}
      className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <Check className={cn('size-3.5 shrink-0', now !== code && 'invisible')} aria-hidden />
      <span className="min-w-0 flex-1">
        {name}
        {note && <span className="block truncate text-[11px] text-muted-foreground">{note}</span>}
      </span>
    </button>
  )
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next)
          void api
            .languages()
            .then((answer) => {
              setLanguages(answer.languages)
              setFolder(answer.folder)
            })
            .catch(() => undefined)
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t('Language')}
          title={t('The language of the page')}
          className={cn(
            'ml-2 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60',
            open && 'bg-accent text-foreground',
          )}
        >
          <Languages className="size-4" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          role="menu"
          aria-label={t('Language')}
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 flex w-64 flex-col rounded-lg border bg-card p-1 shadow-lg outline-none"
        >
          {row('en', t('English'))}
          {languages.map((language) =>
            row(
              language.code,
              language.name,
              language.from === 'own' ? t('Your own file') : language.from ? t('from {0}', language.from) : undefined,
            ),
          )}
          <p className="px-2 pb-1 pt-2 text-[11px] leading-snug text-muted-foreground">
            {t('A translation of your own is a .json file of texts in {0}, or in an add-on’s locales folder. A text it does not have stays in English.', folder || 'locales')}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
