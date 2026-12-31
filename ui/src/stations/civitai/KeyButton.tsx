import { useEffect, useRef, useState, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import { ChevronDown, ExternalLink } from 'lucide-react'

import { api } from '@/api'
import { Button, FOCUS } from '@/components/ui/button'
import { Input } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { CivitaiKey, SiteAccount } from '@/types'

/* The key of a site: one word that opens where it is given, step by step. The key itself is
 * never shown, nor any part of it. */

interface Site {
  name: string
  none: string
  there: string
  again: string
  lost: string
  title: string
  why: string
  make: string
  open: string
  page: string
  field: string
  works: string
  refused: string
  read: () => Promise<CivitaiKey>
  keep: (key: string) => Promise<CivitaiKey>
  account: () => Promise<SiteAccount>
}

const SITES: Record<'civitai' | 'huggingface', Site> = {
  civitai: {
    name: 'Civitai',
    none: t('No key'),
    there: t('Key is set'),
    again: t('Give the key again'),
    lost: t('The kept key cannot be read by this user on this computer. Paste it again.'),
    title: t('Civitai key'),
    why: t('Search works without it. The key is for downloading models their author opened only to those who are signed in.'),
    make: t('Sign in to Civitai and make a key'),
    open: t('Open the page of keys'),
    page: 'https://civitai.com/user/account',
    field: t('API key'),
    works: t('It works. Account: {0}.'),
    refused: t('Civitai no longer accepts this key. Replace it with a new one.'),
    read: api.civitaiKey,
    keep: api.setCivitaiKey,
    account: api.civitaiAccount,
  },
  huggingface: {
    name: 'Hugging Face',
    none: t('No token'),
    there: t('Token is set'),
    again: t('Give the token again'),
    lost: t('The kept token cannot be read by this user on this computer. Paste it again.'),
    title: t('Hugging Face token'),
    why: t('Search and most downloads work without it. The token is for models you have to ask their author for; one that can only read is enough.'),
    make: t('Sign in to Hugging Face and make a token'),
    open: t('Open the page of tokens'),
    page: 'https://huggingface.co/settings/tokens',
    field: t('Token'),
    works: t('It works. Account: {0}.'),
    refused: t('Hugging Face no longer accepts this token. Replace it with a new one.'),
    read: api.hfKey,
    keep: api.setHfKey,
    account: api.hfAccount,
  },
}

/** The number of times the key was asked for that this page has answered. */
let answered = 0

export function KeyButton({ site: of, trigger }: { site: 'civitai' | 'huggingface'; trigger: RefObject<HTMLButtonElement | null> }) {
  const site = SITES[of]
  const asked = useStore((state) => (of === state.keySite ? state.keyAsked : 0))
  const [key, setKey] = useState<CivitaiKey | null>(null)
  const [open, setOpen] = useState(false)
  const [entering, setEntering] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [account, setAccount] = useState<SiteAccount | null>(null)
  const [away, setAway] = useState('') // why it could not be asked whose the key is
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    site
      .read()
      .then(setKey)
      .catch(() => setKey({ set: false, from: '', end: '' }))
  }, [site])
  // `Set the key` from elsewhere (a draft refused for its key) opens it, also when it brought the page here.
  useEffect(() => {
    if (asked <= answered) return
    answered = asked
    setOpen(true)
  }, [asked])
  // Whose the key is, asked each time it is looked at: a key can be taken back on the site.
  const from = key?.from ?? ''
  useEffect(() => {
    if (!open || !from) return
    let gone = false
    setAccount(null)
    setAway('')
    site
      .account()
      .then((found) => !gone && setAccount(found))
      .catch((error: Error) => !gone && setAway(error.message))
    return () => {
      gone = true
    }
  }, [open, key, from, site])
  const close = () => {
    setOpen(false)
    setEntering(false)
    setText('')
    setProblem('')
  }
  const keep = async (value: string) => {
    setProblem('')
    setBusy(true)
    try {
      setKey(await site.keep(value))
      setText('')
      setEntering(false)
    } catch (error) {
      setProblem((error as Error).message)
      field.current?.focus()
    } finally {
      setBusy(false)
    }
  }
  const paste = async () => {
    setProblem('')
    try {
      const found = (await navigator.clipboard.readText()).trim()
      if (found) setText(found)
      else setProblem(t('There is no text on the clipboard.'))
    } catch {
      setProblem(t('The clipboard cannot be read from here: press Ctrl+V in the field.'))
    }
    field.current?.focus()
  }
  const form = entering || !from
  const lost = !from && !!key?.lost
  return (
    <Popover.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <Popover.Trigger asChild>
        <button ref={trigger} type="button" className={cn('flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground', FOCUS)}>
          {from ? site.there : lost ? site.again : site.none}
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-keeps-panels
          aria-label={site.title}
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex w-[360px] max-w-[calc(100vw-16px)] flex-col gap-3 rounded-panel border bg-popover p-4 text-xs text-popover-foreground shadow-elevation-3 outline-none"
        >
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">{site.title}</h3>
            {lost ? (
              <p role="alert" className="text-destructive">{site.lost}</p>
            ) : form ? (
              <p className="text-muted-foreground">{site.why}</p>
            ) : account?.known === false ? (
              <p role="alert" className="text-destructive">{site.refused}</p>
            ) : (
              <p role="status" className="text-muted-foreground">
                {account ? (account.name ? site.works.replace('{0}', account.name) : t('It works.')) : away ? t('The key is kept. Whether it works could not be asked now: {0}', away) : t('Checking…')}
                {from === 'environment' && ` ${t('It is taken from the settings of the system, not from the program.')}`}
              </p>
            )}
            {!form && key?.plain && <p className="text-muted-foreground">{t('It is kept on this computer as plain text: the system has no protected place for it, or did not take it.')}</p>}
          </div>
          {form ? (
            <>
              <ol className="flex flex-col gap-3">
                <li className="flex flex-col items-start gap-1.5">
                  <span className="text-sm"><span className="mr-1.5 font-semibold text-chosen-text">1</span>{site.make}</span>
                  <Button variant="outline" size="sm" asChild className="ml-3.5">
                    <a href={site.page} target="_blank" rel="noreferrer">
                      {site.open}
                      <ExternalLink aria-hidden />
                    </a>
                  </Button>
                </li>
                <li className="flex flex-col gap-1.5">
                  <span className="text-sm"><span className="mr-1.5 font-semibold text-chosen-text">2</span>{t('Paste it here')}</span>
                  <div className="ml-3.5 flex gap-2">
                    <Input
                      ref={field}
                      type="password"
                      autoComplete="off"
                      aria-label={site.field}
                      aria-invalid={!!problem}
                      placeholder={site.field}
                      value={text}
                      onChange={(event) => {
                        setText(event.target.value)
                        setProblem('')
                      }}
                      onKeyDown={(event) => event.key === 'Enter' && text.trim() && void keep(text)}
                      className={cn('min-w-0 flex-1', problem && 'border-destructive')}
                    />
                    <Button variant="outline" onClick={() => void paste()}>{t('Paste')}</Button>
                  </div>
                  {problem && <p role="alert" className="ml-3.5 text-destructive">{problem}</p>}
                </li>
              </ol>
              <div className="flex justify-end gap-2">
                {lost && <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => void keep('')}>{t('Do without it')}</Button>}
                <Button variant="ghost" onClick={() => (from ? (setEntering(false), setText(''), setProblem('')) : close())}>{t('Cancel')}</Button>
                <Button variant="outline" busy={busy} disabled={!text.trim()} onClick={() => void keep(text)}>{t('Check and save')}</Button>
              </div>
            </>
          ) : (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setEntering(true)}>{from === 'environment' ? t('Set another for the program') : t('Replace')}</Button>
              {from === 'file' && <Button variant="ghost" busy={busy} onClick={() => void keep('')}>{t('Delete')}</Button>}
            </div>
          )}
          {!form && problem && <p role="alert" className="text-destructive">{problem}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
