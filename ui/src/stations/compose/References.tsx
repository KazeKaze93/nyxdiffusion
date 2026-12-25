import { useRef, useState } from 'react'
import { ArrowLeft, ImagePlus, QrCode, Search } from 'lucide-react'

import { api } from '@/api'
import { Select, Slider } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { GOING_ON, familyOf, useStore } from '@/store'
import type { RefKind } from '@/types'

import { OpenverseDialog, Attribution } from './OpenverseDialog'
import { PoseEditor } from './PoseEditor'
import { t } from '@/lib/i18n'
import { BlockHead } from './PanelBlock'

const WORDS: Record<RefKind, { label: string; hint: string }> = {
  pose: { label: t('Pose'), hint: t('The body follows the pose. Your prompt and styles set the person and the scene.') },
  character: {
    label: t('Character'),
    hint: t('The picture transfers the person\'s hair, face and how they are drawn. Your prompt and styles set the scene.'),
  },
  style: {
    label: t('Style'),
    hint: t('Transfers the palette, linework and much of the picture itself. The strongest of the three: lower the weight to follow more of your own request.'),
  },
}

/** The reference cards as tiles: click puts one into the request, or takes it out. With
 * `picking`, a click instead chooses the card for a guide (its card or its mask) and the
 * request's references are left alone. */
export function ReferenceGrid({ picking }: { picking?: { title: string; about: string; onPick: (id: string) => void; onBack: () => void } }) {
  const cards = useStore((state) => state.refCards)
  const ways = useStore((state) => state.refWays)
  const chosen = useStore((state) => state.request?.refs) ?? []
  // With regions, a reference is followed for its pose only: where the host has no Pose way, none can be put in.
  const regions = useStore((state) => !!state.request?.regions)
  // None while the pass goes on with a second model.
  const goingOn = useStore((state) => !!state.request?.switch)
  const { addReference, toggleRef, deleteReference } = useStore.getState()
  const file = useRef<HTMLInputElement>(null)
  const [sure, setSure] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  // A QR code made into a card: the text it says, while the tile asks for it.
  const [qr, setQr] = useState<string | null>(null)
  const makeQr = async () => {
    if (qr === null || !qr.trim()) return
    try {
      const { card, cards } = await api.referenceQr(qr)
      useStore.setState({ refCards: cards, error: '' })
      setQr(null)
      picking?.onPick(card.id)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    }
  }
  // A picture held over the page: the zone says it takes it, rather than have its settings read.
  const [over, setOver] = useState(false)
  // A file brought to a picker is the picture asked for: it is picked at once, the first one of several.
  const takeFiles = async (files: File[]) => {
    const added = await Promise.all(files.map((file) => addReference(file)))
    const first = added.find(Boolean)
    if (picking && first) picking.onPick(first)
  }
  const full = chosen.length >= 3
  const noWay = goingOn || (regions ? !ways.some((way) => way.kind === 'pose') : ways.length === 0)
  return (
    <div
      className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto p-4"
      onDragOver={(event) => {
        // A picture is this page's to take, anything else (a recipe) is left to the whole page.
        if (!Array.from(event.dataTransfer.items).some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return
        event.preventDefault()
        event.stopPropagation()
        if (useStore.getState().dragging) useStore.setState({ dragging: false })
        setOver(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(event) => {
        setOver(false)
        const pictures = Array.from(event.dataTransfer.files).filter((entry) => entry.type.startsWith('image/'))
        if (!pictures.length) return
        event.preventDefault()
        event.stopPropagation()
        void takeFiles(pictures)
      }}
    >
      {picking && (
        <div className="mb-3 flex items-center gap-3">
          <button
            type="button"
            onClick={picking.onBack}
            className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            {t('Back')}</button>
          <h2 className="shrink-0 text-sm font-bold">{picking.title}</h2>
          <p className="min-w-0 text-xs leading-snug text-muted-foreground">{picking.about}</p>
        </div>
      )}
      {!picking && ways.length === 0 && (
        <p className="mb-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
          {t('This engine cannot follow reference images: it has no ControlNet. They can be kept, but not used.')}</p>
      )}
      {!picking && goingOn && <p className="mb-3 text-xs text-muted-foreground">{GOING_ON}</p>}
      {!picking && !goingOn && regions && ways.length > 0 && <p className="mb-3 text-xs text-muted-foreground">{t('Not with regions: a Pose reference only.')}</p>}
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          void takeFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      {/* One place for files; the other two ways are small beside it. It fills the page while there are no pictures. */}
      <div
        className={cn(
          'mb-3 flex shrink-0 rounded-lg border border-dashed',
          cards.length ? 'flex-wrap items-center justify-between gap-2 p-2' : 'min-h-[260px] flex-col items-center justify-center gap-4 p-6 text-center',
          over ? 'border-chosen bg-chosen/10' : 'border-input',
        )}
      >
        <button
          type="button"
          onClick={() => file.current?.click()}
          className={cn(
            'flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
            !cards.length && 'flex-col gap-3 px-6 py-4',
          )}
        >
          <ImagePlus className={cn('shrink-0 text-muted-foreground', cards.length ? 'size-4' : 'size-8')} aria-hidden />
          {t('Drop a picture here, or choose a file')}</button>
        <div className="flex flex-wrap items-center gap-2">
          {!picking && (
            <button
              type="button"
              onClick={() => setFinding(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
            >
              <Search className="size-3.5" aria-hidden />
              {t('Find on Openverse')}</button>
          )}
          <button
            type="button"
            aria-expanded={qr !== null}
            onClick={() => setQr(qr === null ? '' : null)}
            title={t('A QR code as a reference image: with a QR ControlNet, the picture is drawn round it and can still be scanned')}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-2.5 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          >
            <QrCode className="size-3.5" aria-hidden />
            {t('A QR code')}</button>
        </div>
      </div>
      {qr !== null && (
        <form
          className="mb-3 flex max-w-md flex-col gap-2 rounded-md border border-input p-3"
          onSubmit={(event) => {
            event.preventDefault()
            void makeQr()
          }}
        >
          <label className="text-xs text-muted-foreground" htmlFor="qr-text">{t('What the code says: a link or a few words')}</label>
          <textarea
            id="qr-text"
            autoFocus
            rows={3}
            value={qr}
            maxLength={1000}
            onChange={(event) => setQr(event.target.value)}
            className="scroll-thin resize-none rounded-md border border-input bg-transparent px-2 py-1 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          />
          <div className="flex gap-1.5">
            <button type="submit" disabled={!qr.trim()} className="h-7 flex-1 rounded-md border border-input text-xs font-medium outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:bg-disabled disabled:text-disabled-foreground">
              {t('Make the QR code')}</button>
            <button type="button" onClick={() => setQr(null)} className="h-7 rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring">
              {t('Cancel')}</button>
          </div>
        </form>
      )}
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(180px, 100%), 1fr))' }}>
        {cards.map((card) => {
          const on = !picking && chosen.some((pick) => pick.id === card.id)
          return (
            <div key={card.id} className="group relative">
              <button
                type="button"
                aria-pressed={picking ? undefined : on}
                aria-label={
                  picking
                    ? t('{0}: press to choose it', card.name || t('Reference picture'))
                    : `${card.name || t('Reference picture')}: ${on ? t('in use, press to remove') : t('press to use it')}`
                }
                disabled={!picking && !on && (full || noWay)}
                title={!picking && !on && full ? t('Up to three reference images at a time') : card.name}
                onClick={() => (picking ? picking.onPick(card.id) : toggleRef(card.id))}
                className={cn(
                  'block w-full overflow-hidden rounded-md border bg-card outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:opacity-50',
                  on ? 'border-chosen ring-1 ring-chosen' : 'hover:border-input',
                )}
              >
                <img src={api.referenceUrl(card.id, 'thumb')} alt="" loading="lazy" className="aspect-[3/4] w-full object-cover" />
                <span className="block truncate px-2 py-1 text-left text-xs">{card.name || t('Picture')}</span>
              </button>
              <Attribution card={card} className="px-1 pt-0.5" />
              {on && (
                <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-chosen px-1.5 py-0.5 text-2xs font-medium text-chosen-foreground">
                  {t('Chosen')}</span>
              )}
              {sure === card.id ? (
                <button
                  type="button"
                  onClick={() => {
                    setSure(null)
                    void deleteReference(card.id)
                  }}
                  onBlur={() => setSure(null)}
                  className="absolute right-1.5 top-1.5 rounded bg-destructive px-1.5 py-0.5 text-2xs text-destructive-foreground"
                >
                  {t('Delete for good')}</button>
              ) : (
                <button
                  type="button"
                  aria-label={t('Delete {0}', card.name || t('the reference picture'))}
                  title={t('Delete this reference image')}
                  onClick={() => setSure(card.id)}
                  className="absolute right-1.5 top-1.5 hidden size-6 items-center justify-center rounded bg-background/90 text-xs leading-none ring-1 ring-border hover:bg-accent group-focus-within:flex group-hover:flex"
                >
                  ×
                </button>
              )}
            </div>
          )
        })}
      </div>
      <OpenverseDialog open={finding} onClose={() => setFinding(false)} />
      <p className={cn('mt-4 max-w-xl text-2xs leading-snug text-muted-foreground', picking && 'hidden')}>
        {t('A reference image is a picture the model follows: for its pose, for who is in it, or for its style. Add pictures from your disk here, or open any result large and press “Use as a reference”. Three at most are used at a time.')}</p>
    </div>
  )
}

/** The reference cards of the request, each with what of it is followed and how strongly. */
export function ChosenReferences() {
  const chosen = useStore((state) => state.request?.refs) ?? []
  const cards = useStore((state) => state.refCards)
  const ways = useStore((state) => state.refWays)
  // Where the host has pose guides, a Pose reference is the quick way and a guide the full one.
  // Not with a model of a family of its own (Anima and the other DiT models): those have no guides.
  const poseGuides = useStore((state) => !!state.options?.controls?.types.pose && !familyOf(state))
  const regions = useStore((state) => !!state.request?.regions)
  // An Anima model follows the outline of the picture, not a skeleton.
  const anima = useStore((state) => familyOf(state) === 'anima')
  const [editing, setEditing] = useState<string | null>(null)
  const { toggleRef, setRef } = useStore.getState()
  if (!chosen.length) return null
  return (
    <div className="flex flex-col gap-2">
      <BlockHead label={t('Reference images')} count={chosen.length} />
      {chosen.map((pick) => {
        const card = cards.find((entry) => entry.id === pick.id)
        const way = ways.find((entry) => entry.kind === pick.kind)
        return (
          <div key={pick.id} className="flex gap-2 rounded-md border p-1.5">
            <img src={api.referenceUrl(pick.id, 'thumb')} alt="" className="h-20 w-[60px] shrink-0 rounded object-cover" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-1">
                <Select
                  small
                  label={t('What of {0} is followed', card?.name || t('the picture'))}
                  className="flex-1"
                  value={pick.kind}
                  onValueChange={(value) => setRef(pick.id, { kind: value as RefKind })}
                  items={ways.map((entry) => ({ value: entry.kind, label: WORDS[entry.kind].label, disabled: regions && entry.kind !== 'pose' }))}
                />
                <button
                  type="button"
                  aria-label={t('Remove {0}', card?.name || t('the reference picture'))}
                  title={t('Stop using')}
                  onClick={() => toggleRef(pick.id)}
                  className="size-7 shrink-0 rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
                >
                  ×
                </button>
              </div>
              <label className="flex items-center gap-2 text-2xs text-muted-foreground">
                {t('Weight')}<Slider
                  label={t('Weight')}
                  className="min-w-0 flex-1"
                  min={0.1}
                  max={2}
                  step={0.05}
                  value={[pick.weight]}
                  onValueChange={([weight]) => setRef(pick.id, { weight })}
                />
                <span className="w-7 text-right tabular-nums">{pick.weight.toFixed(2)}</span>
              </label>
              {regions && (
                <p className={cn('text-2xs leading-snug', pick.kind === 'pose' ? 'text-muted-foreground' : 'text-destructive')}>
                  {t('Not with regions: a Pose reference only.')}</p>
              )}
              {pick.kind === 'pose' && (
                <button
                  type="button"
                  disabled={anima}
                  title={anima ? t('An Anima model follows the outline of the picture, not a skeleton.') : t('Move its joints, mirror it, add a figure')}
                  onClick={() => setEditing(pick.id)}
                  className="h-7 self-start rounded-md border border-input px-2 text-xs outline-none hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground"
                >
                  {card?.pose ? t('Edit the pose') : t('Set the pose by hand')}
                </button>
              )}
              {editing === pick.id && <PoseEditor cardId={pick.id} name={card?.name ?? ''} onClose={() => setEditing(null)} />}
              <p className="text-2xs leading-snug text-muted-foreground" title={way ? t('Here: {0}', way.with) : undefined}>
                {pick.kind === 'pose' && poseGuides
                  ? t('The pose of the body is followed, with the usual settings. To choose the preprocessor, the model or the steps, add a ControlNet of kind Pose instead.')
                  : WORDS[pick.kind].hint}
              </p>
            </div>
          </div>
        )
      })}
    </div>
  )
}
