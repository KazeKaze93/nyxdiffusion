import { useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { Check, ExternalLink, X } from 'lucide-react'

import { api, says } from '@/api'
import { Button, QUIET_LINK } from '@/components/ui/button'
import { Switch } from '@/components/ui/controls'
import { DISABLED } from '@/components/Shell'
import { shortSize } from '@/lib/civitai'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import type { DraftPreview } from '@/types'
import { t } from '@/lib/i18n'

/* A draft post on Civitai: choose pictures in work and write, see exactly what
 * will be sent, then make the draft. Nothing is ever published from here. */

const MOST = 20
const KEY_PROBLEM = /\bkey\b/i

type Step = 'write' | 'look' | 'sending' | 'sent'

export function DraftPost() {
  const open = useStore((state) => state.draftOpen)
  const tray = useStore((state) => state.tray)
  const [step, setStep] = useState<Step>('write')
  const [ids, setIds] = useState<string[]>([])
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [tagText, setTagText] = useState('')
  const [words, setWords] = useState(false)
  const [preview, setPreview] = useState<DraftPreview | null>(null)
  const [looking, setLooking] = useState(false)
  const [problem, setProblem] = useState('')
  const [keyless, setKeyless] = useState(false)
  const [made, setMade] = useState<{ url: string } | null>(null)

  const away = useRef(false)
  // Each opening starts afresh: nothing ticked, nothing written.
  useEffect(() => {
    if (!open) return
    // Back from setting the key: what was written is still here.
    if (away.current) {
      away.current = false
      setProblem('')
      setKeyless(false)
      return
    }
    setStep('write')
    setIds([])
    setTitle('')
    setDetail('')
    setTags([])
    setTagText('')
    setWords(false)
    setPreview(null)
    setProblem('')
    setMade(null)
  }, [open])

  /** The version of a picture the tray shows: the finished one when there is one. */
  const shown = (id: string) => tray.find((picture) => picture.id === id)?.final || id
  const body = () => ({ ids: ids.map(shown), title: title.trim(), detail: detail.trim(), tags, words })
  const close = () => useStore.getState().setDraftOpen(false)
  const sending = step === 'sending'

  const addTags = (text: string) => {
    const next = [...tags]
    for (const part of text.split(',')) {
      const tag = part.trim().slice(0, 60)
      if (tag && next.length < 10 && !next.some((one) => one.toLowerCase() === tag.toLowerCase())) next.push(tag)
    }
    setTags(next)
    setTagText('')
  }

  const look = async (said = '') => {
    setLooking(true)
    setProblem('')
    setKeyless(false)
    try {
      setPreview(await api.draftPreview(body()))
      setStep('look')
      setProblem(said)
    } catch (error) {
      setPreview(null)
      setStep('look')
      setProblem((error as Error).message)
      setKeyless(says(error, KEY_PROBLEM))
    } finally {
      setLooking(false)
    }
  }

  const send = async () => {
    if (!preview) return
    setStep('sending')
    setProblem('')
    try {
      const answer = await api.draftPost({ ...body(), token: preview.token })
      setMade({ url: answer.url })
      setStep('sent')
    } catch (error) {
      const message = (error as Error).message
      if (says(error, /not the one shown/)) {
        await look(message)
        return
      }
      setStep('look')
      setProblem(message)
      setKeyless(says(error, KEY_PROBLEM))
    }
  }

  const total = preview?.pictures.reduce((sum, picture) => sum + picture.bytes, 0) ?? 0

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !sending && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[hsl(var(--canvas)/0.7)]" />
        <Dialog.Content
          data-keeps-panels
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => sending && event.preventDefault()}
          onPointerDownOutside={(event) => sending && event.preventDefault()}
          onInteractOutside={(event) => sending && event.preventDefault()}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[760px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-card p-4 shadow-lg outline-none"
        >
          <div className="flex items-baseline gap-2">
            <Dialog.Title className="flex-1 text-md font-bold">
              {step === 'write' ? t('A draft post on Civitai') : step === 'sent' ? t('The draft is made') : t('What will be sent')}
            </Dialog.Title>
            {step !== 'sent' && <span className="text-xs text-muted-foreground">{step === 'write' ? t('1 · choose and write') : t('2 · review and upload')}</span>}
          </div>
          <p className="text-xs text-muted-foreground">{t('The draft is uploaded to Civitai but not published. You publish it there yourself.')}</p>

          {step === 'write' && (
            <div className="flex min-h-0 gap-4">
              <div className="flex w-[344px] shrink-0 flex-col gap-2">
                <div className="flex items-center gap-3 text-xs">
                  <span className="flex-1 text-muted-foreground">
                    {ids.length >= MOST ? t('{0} of {1} chosen: post limit reached', MOST, MOST) : t('Tray pictures · {0} of {1} chosen', ids.length, MOST)}
                  </span>
                  <button type="button" className={QUIET_LINK} onClick={() => setIds(tray.slice(0, MOST).map((picture) => picture.id))}>
                    {t('All')}</button>
                  <button type="button" className={QUIET_LINK} onClick={() => setIds([])}>
                    {t('None')}</button>
                </div>
                <div role="group" aria-label={t('Tray pictures')} className="scroll-thin grid max-h-[52vh] grid-cols-3 gap-2 overflow-y-auto p-1">
                  {tray.map((picture) => {
                    const ticked = ids.includes(picture.id)
                    const full = !ticked && ids.length >= MOST
                    return (
                      <button
                        key={picture.id}
                        type="button"
                        role="checkbox"
                        aria-checked={ticked}
                        aria-label={t('Seed {0}', String(picture.params.seed ?? ''))}
                        disabled={full}
                        onClick={() => setIds(ticked ? ids.filter((one) => one !== picture.id) : [...ids, picture.id])}
                        className={cn(
                          'relative h-[132px] w-[104px] overflow-hidden rounded-md outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:opacity-40',
                          ticked && 'ring-[3px] ring-chosen',
                        )}
                      >
                        <img src={api.imageUrl(picture.final || picture.id, 'thumb')} alt="" className="h-full w-full object-cover" />
                        {ticked && (
                          <span className="absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-chosen text-chosen-foreground">
                            <Check className="size-3" aria-hidden />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t('Title')}</span>
                  <input
                    value={title}
                    maxLength={200}
                    onChange={(event) => setTitle(event.target.value)}
                    className="h-8 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t('Text')}</span>
                  <textarea
                    rows={5}
                    value={detail}
                    maxLength={5000}
                    onChange={(event) => setDetail(event.target.value)}
                    className="scroll-thin resize-y rounded-md border border-input bg-transparent px-2 py-1.5 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                  />
                </label>
                <div className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{t('Tags ·')}{' '}{tags.length} {' '}{t('of 10')}</span>
                  <div className="flex flex-wrap items-center gap-1 rounded-md border border-input p-1">
                    {tags.map((tag) => (
                      <span key={tag} className="flex h-6 items-center gap-1 rounded bg-secondary pl-2 pr-1">
                        {tag}
                        <button type="button" aria-label={t('Remove {0}', tag)} onClick={() => setTags(tags.filter((one) => one !== tag))} className="rounded outline-none hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
                          <X className="size-3" aria-hidden />
                        </button>
                      </span>
                    ))}
                    <input
                      aria-label={t('Add a tag')}
                      placeholder={tags.length < 10 ? t('Add a tag') : ''}
                      disabled={tags.length >= 10}
                      value={tagText}
                      onChange={(event) => (event.target.value.includes(',') ? addTags(event.target.value) : setTagText(event.target.value))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          addTags(tagText)
                        }
                      }}
                      onBlur={() => tagText.trim() && addTags(tagText)}
                      className="h-6 min-w-[90px] flex-1 bg-transparent px-1 outline-none placeholder:text-placeholder"
                    />
                  </div>
                </div>
                <label className="flex items-center justify-between gap-3 text-xs">
                  {t('Send the prompt each picture was made with')}<Switch aria-label={t('Send the prompt each picture was made with')} checked={words} onCheckedChange={setWords} className="data-[state=checked]:bg-foreground" />
                </label>
                <p className="-mt-2 text-2xs text-muted-foreground">{t('Civitai reads the prompt from inside each PNG. Off: only the pictures are uploaded.')}</p>
              </div>
            </div>
          )}

          {(step === 'look' || step === 'sending') && (
            <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto">
              {preview && (
                <>
                  <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">{t('To')}</dt>
                    <dd>{t('your Civitai account, as a draft')}</dd>
                    <dt className="text-muted-foreground">{t('Title')}</dt>
                    <dd className="min-w-0 break-words">{preview.title || '—'}</dd>
                    <dt className="text-muted-foreground">{t('Tags')}</dt>
                    <dd>{preview.tags.join(', ') || '—'}</dd>
                    <dt className="text-muted-foreground">{t('Prompt')}</dt>
                    <dd>{preview.words ? t('inside each picture') : t('not included')}</dd>
                  </dl>
                  <ul aria-label={t('The pictures that will be sent')} className="flex flex-col gap-1.5">
                    {preview.pictures.map((picture) => (
                      <li key={picture.id} className="flex items-center gap-3">
                        <img src={api.imageUrl(picture.id, 'thumb')} alt="" className="h-[58px] w-[46px] shrink-0 rounded object-cover" />
                        <div className="flex min-w-0 flex-col">
                          <span className="text-xs tabular-nums">
                            {picture.width} × {picture.height} · {shortSize(picture.bytes)}
                          </span>
                          {preview.words && (
                            <span className="truncate text-2xs text-muted-foreground" title={picture.words}>
                              {picture.words || t('no prompt in this picture')}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="text-2xs text-muted-foreground">
                    {t('{0} {0|picture|pictures}', preview.pictures.length)} · {shortSize(total)} {' '}{t('· sent one by one, this takes a while')}</p>
                </>
              )}
            </div>
          )}

          {step === 'sent' && made && (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm">{t('The draft is on Civitai. It is not published.')}</p>
            </div>
          )}

          {sending && (
            <div className="flex flex-col gap-1">
              <div className="h-0.5 overflow-hidden rounded bg-secondary">
                <div className="nx-moving h-full w-1/3 bg-foreground" />
              </div>
              <span className="text-2xs text-muted-foreground">{t('Uploading pictures one by one; the upload cannot be stopped.')}</span>
            </div>
          )}

          {problem && (
            <p role="alert" className="text-xs text-destructive">
              {problem}{' '}
              {keyless && (
                <button type="button" className={cn(QUIET_LINK, 'text-destructive')} onClick={() => {
                  away.current = true
                  useStore.getState().askKey()
                }}>
                  {t('Set the key')}</button>
              )}
            </p>
          )}

          <div className="flex justify-end gap-2">
            {step === 'write' && (
              <>
                <Button variant="ghost" onClick={close}>
                  {t('Cancel')}</Button>
                <Button variant="outline" disabled={!ids.length || looking} onClick={() => void look()}>
                  {looking ? t('Looking…') : t('See exactly what will be sent')}
                </Button>
              </>
            )}
            {(step === 'look' || sending) && (
              <>
                <Button variant="ghost" disabled={sending} onClick={close}>
                  {t('Cancel')}</Button>
                <Button
                  variant="outline"
                  disabled={sending}
                  onClick={() => {
                    setProblem('')
                    setStep('write')
                  }}
                >
                  {t('Back')}</Button>
                <Button className={DISABLED} disabled={!preview || sending || looking} onClick={() => void send()}>
                  {sending ? t('Uploading draft…') : t('Upload draft to Civitai')}
                </Button>
              </>
            )}
            {step === 'sent' && made && (
              <>
                <Button variant="outline" asChild>
                  <a href={made.url} target="_blank" rel="noreferrer">
                    {t('Open the draft on Civitai')}<ExternalLink className="size-3.5" aria-hidden />
                  </a>
                </Button>
                <Button variant="ghost" onClick={close}>
                  {t('Close')}</Button>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
