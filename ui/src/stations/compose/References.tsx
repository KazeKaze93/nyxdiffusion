import { useRef, useState } from 'react'
import { ArrowLeft, ImagePlus, Images, PersonStanding, QrCode, Search, X } from 'lucide-react'

import { ICON_GHOST, SMALL_OUTLINE } from '@/components/ui/button'
import { api } from '@/api'
import { Select, Slider } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { KitOffer } from '@/components/KitInstall'
import { DeleteReference } from '@/components/DeleteReference'
import { BoxOf, FaceChoice } from '@/components/FaceChoice'
import { LOW_HIDDEN, PicturePicker, PictureSources, useDroppedPictures, usePastedPictures, usePictureIntake } from '@/components/PicturePicker'
import { GOING_ON, controlBaseOf, familyOf, useStore } from '@/store'
import { canControl, kindsFor } from '@/lib/controls'
import type { RefKind } from '@/types'

import { OpenverseDialog, Attribution } from './OpenverseDialog'
import { PoseEditor } from './PoseEditor'
import { PoseShelf, type PoseAs } from './PoseShelf'
import { t } from '@/lib/i18n'
import { BlockHead } from './PanelBlock'

const WORDS: Record<RefKind, { label: string; hint: string }> = {
  pose: { label: t('Pose'), hint: t('The body follows the pose. Your prompt and styles set the person and the scene.') },
  character: {
    label: t('Character'),
    hint: t('The picture transfers the person\'s hair, face and how they are drawn. Your prompt and styles set the scene.'),
  },
  face: {
    label: t('Face'),
    hint: t('Follows the face and the hair around it. The scene comes from your prompt, and so do the clothes if it names them. The likeness is close, not exact.'),
  },
  style: {
    label: t('Style'),
    hint: t('Transfers the palette, linework and much of the picture itself. The strongest of the three: lower the weight to follow more of your own request.'),
  },
}

/** A QR code made into a reference card: the text it says is asked for. */
function QrForm({ onMade, onClose }: { onMade: (id: string) => void; onClose: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const make = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      const { card, cards } = await api.referenceQr(text)
      useStore.setState({ refCards: cards, error: '' })
      onMade(card.id)
    } catch (error) {
      useStore.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="flex max-w-md shrink-0 flex-col gap-2 rounded-md border border-input p-3"
      onSubmit={(event) => {
        event.preventDefault()
        void make()
      }}
    >
      <label className="text-xs text-muted-foreground" htmlFor="qr-text">{t('What the code says: a link or a few words')}</label>
      <textarea
        id="qr-text"
        autoFocus
        rows={3}
        value={text}
        maxLength={1000}
        onChange={(event) => setText(event.target.value)}
        className="scroll-thin resize-none rounded-md border border-input bg-transparent px-2 py-1 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
      />
      <div className="flex gap-1.5">
        <button type="submit" disabled={!text.trim() || busy} className={cn(SMALL_OUTLINE, 'flex-1')}>
          {t('Make the QR code')}</button>
        <button type="button" onClick={onClose} className={SMALL_OUTLINE}>
          {t('Cancel')}</button>
      </div>
    </form>
  )
}

function QrButton({ open, onClick, className }: { open: boolean; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onClick}
      title={t('A QR code as a reference image: with a QR ControlNet, the picture is drawn round it and can still be scanned')}
      className={cn(SMALL_OUTLINE, 'h-8', className)}
    >
      <QrCode className="size-3.5" aria-hidden />
      {t('A QR code')}</button>
  )
}

function PosesButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={t('Standing, walking, sitting and more, seen from any side, as a skeleton or a map of depth')} className={cn(SMALL_OUTLINE, 'h-8')}>
      <PersonStanding className="size-3.5" aria-hidden />
      {t('Ready poses')}</button>
  )
}

/** The picture of a ControlNet, or its mask, chosen over the middle of Generate. */
export function PickForGuide({ title, about, poses, onPick, onBack }: { title: string; about: string; /** Whether a ready pose may be it. */ poses: boolean; /** `as`: what a ready pose was taken as. */ onPick: (id: string, as?: PoseAs) => void; onBack: () => void }) {
  const [qr, setQr] = useState(false)
  const [posing, setPosing] = useState(false)
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex shrink-0 items-center gap-3">
        <button type="button" onClick={onBack} className={SMALL_OUTLINE}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {t('Back')}</button>
        <h2 className="min-w-0 text-sm font-bold" title={about}>{title}</h2>
      </div>
      <p className={cn('shrink-0 text-xs leading-snug text-muted-foreground', LOW_HIDDEN)}>{about}</p>
      {qr && <QrForm onMade={onPick} onClose={() => setQr(false)} />}
      <PictureSources wide takes="card" onPick={onPick} beside={<>{poses && <PosesButton onClick={() => setPosing(true)} />}<QrButton open={qr} onClick={() => setQr(!qr)} /></>} />
      {posing && <PoseShelf onClose={() => setPosing(false)} onMade={onPick} />}
    </div>
  )
}

/** The reference cards as tiles: click puts one into the request, or takes it out. */
export function ReferenceGrid() {
  const cards = useStore((state) => state.refCards)
  const ways = useStore((state) => state.refWays)
  const chosen = useStore((state) => state.request?.refs) ?? []
  // With regions, a reference is followed for its pose only: where the host has no Pose way, none can be put in.
  const regions = useStore((state) => !!state.request?.regions)
  // None while the pass goes on with a second model.
  const goingOn = useStore((state) => !!state.request?.switch)
  const family = useStore(familyOf)
  const { toggleRef } = useStore.getState()
  const file = useRef<HTMLInputElement>(null)
  const [finding, setFinding] = useState(false)
  const [qr, setQr] = useState(false)
  const [posing, setPosing] = useState(false)
  // What is brought here is kept as a card; it goes into the request by a click, as any other.
  const { takeFiles, takePicture } = usePictureIntake('card', () => undefined)
  usePastedPictures((files) => void takeFiles(files))
  const [over, drop] = useDroppedPictures({ onFiles: (files) => void takeFiles(files), onPicture: takePicture })
  const full = chosen.length >= 3
  const noWay = goingOn || (regions ? !ways.some((way) => way.kind === 'pose') : ways.length === 0)
  return (
    <div
      className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto p-4"
      {...drop}
    >
      {ways.length === 0 && (
        <p className="mb-3 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs leading-relaxed">
          {family
            ? family === 'krea2'
              ? t('Krea 2 follows a reference image by a small model of its own. Download one below.')
              : t('This model cannot use reference images. You can keep them here and switch to one that can: SDXL, SD 1.5, Anima, FLUX.2 Klein, FLUX.3 Klein, Qwen-Image 2.1, Ideogram 4.6 or Krea 2.')
            : t('This engine has no ControlNet, so it cannot use reference images. You can still keep them here.')}</p>
      )}
      {family === 'krea2' && <div className="mb-3 flex flex-col gap-2"><KitOffer id="krea-look" /><KitOffer id="krea-pose" /></div>}
      {goingOn && <p className="mb-3 text-xs text-muted-foreground">{GOING_ON}</p>}
      {!goingOn && regions && ways.length > 0 && <p className="mb-3 text-xs text-muted-foreground">{t('Not with regions: a Pose reference only.')}</p>}
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          if (files.length) void takeFiles(files)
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
          {t('Drop a picture here, press Ctrl+V or choose a file')}</button>
        <div className="flex flex-wrap items-center gap-2">
          <PicturePicker label={t('Add a reference image')} takes="card" references={false} onPick={() => undefined}>
            <button type="button" className={cn(SMALL_OUTLINE, 'h-8')}>
              <Images className="size-3.5" aria-hidden />
              {t('From my pictures')}</button>
          </PicturePicker>
          <button type="button" onClick={() => setFinding(true)} className={cn(SMALL_OUTLINE, 'h-8')}>
            <Search className="size-3.5" aria-hidden />
            {t('Find on Openverse')}</button>
          <PosesButton onClick={() => setPosing(true)} />
          <QrButton open={qr} onClick={() => setQr(!qr)} />
        </div>
      </div>
      {qr && <div className="mb-3"><QrForm onMade={() => setQr(false)} onClose={() => setQr(false)} /></div>}
      <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(180px, 100%), 1fr))' }}>
        {cards.map((card) => {
          const on = chosen.some((pick) => pick.id === card.id)
          return (
            <div key={card.id} className="group relative">
              <button
                type="button"
                aria-pressed={on}
                aria-label={`${card.name || t('Reference picture')}: ${on ? t('in use, press to remove') : t('press to use it')}`}
                disabled={!on && (full || noWay)}
                title={!on && full ? t('Up to three reference images at a time') : card.name}
                onClick={() => toggleRef(card.id)}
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
              <DeleteReference id={card.id} name={card.name} />
            </div>
          )
        })}
      </div>
      {posing && <PoseShelf onClose={() => setPosing(false)} onMade={() => undefined} />}
      <OpenverseDialog open={finding} onClose={() => setFinding(false)} />
      <p className="mt-4 max-w-xl text-2xs leading-snug text-muted-foreground">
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
  const poseGuides = useStore((state) => canControl(familyOf(state), state.options?.controls) && kindsFor(controlBaseOf(state), state.options?.controls).includes('pose'))
  const regions = useStore((state) => !!state.request?.regions)
  // An Anima model follows the outline of the picture, not a skeleton.
  const anima = useStore((state) => familyOf(state) === 'anima')
  const klein = useStore((state) => familyOf(state) === 'flux2klein')
  const [editing, setEditing] = useState<string | null>(null)
  const { toggleRef, setRef } = useStore.getState()
  if (!chosen.length) return null
  return (
    <div className="flex flex-col gap-2" data-chosen-references>
      <BlockHead label={t('Reference images')} count={chosen.length} />
      {chosen.map((pick) => {
        const card = cards.find((entry) => entry.id === pick.id)
        const way = ways.find((entry) => entry.kind === pick.kind)
        return (
          <div key={pick.id} className="flex gap-2 rounded-md border p-1.5">
            {pick.kind === 'face' && pick.box
              ? <BoxOf id={pick.id} box={pick.box} className="size-[60px] shrink-0 rounded" />
              : <img src={api.referenceUrl(pick.id, 'thumb')} alt="" className="h-20 w-[60px] shrink-0 rounded object-cover" />}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-1">
                <Select
                  small
                  label={t('What of {0} is followed', card?.name || t('the picture'))}
                  className="flex-1"
                  value={pick.kind}
                  onValueChange={(value) => setRef(pick.id, { kind: value as RefKind, box: undefined, turn: undefined, start: undefined })}
                  items={ways.map((entry) => ({ value: entry.kind, label: WORDS[entry.kind].label, disabled: regions && entry.kind !== 'pose' }))}
                />
                <button
                  type="button"
                  aria-label={t('Remove {0}', card?.name || t('the reference picture'))}
                  title={t('Stop using')}
                  onClick={() => toggleRef(pick.id)}
                  className={ICON_GHOST}
                >
                  <X aria-hidden />
                </button>
              </div>
              {way?.weight !== false && <label className="flex items-center gap-2 text-2xs text-muted-foreground">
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
              </label>}
              {pick.kind === 'face' && <FaceChoice id={pick.id} name={card?.name ?? ''} box={pick.box} onBox={(box) => setRef(pick.id, { box })} />}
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
                  className={cn(SMALL_OUTLINE, 'self-start')}
                >
                  {card?.pose ? t('Edit the pose') : t('Set the pose by hand')}
                </button>
              )}
              {editing === pick.id && <PoseEditor cardId={pick.id} name={card?.name ?? ''} onClose={() => setEditing(null)} />}
              <p className="text-2xs leading-snug text-muted-foreground" title={way ? t('Here: {0}', way.with) : undefined}>
                {pick.kind === 'pose' && poseGuides
                  ? t('The pose of the body is followed, with the usual settings. To choose the preprocessor, the model or the steps, add a ControlNet of kind Pose instead.')
                  : WORDS[pick.kind].hint}
                {pick.kind === 'character' && way && !ways.some((entry) => entry.kind === 'face') && ` ${t('To follow the face alone, use a FLUX.2 Klein, FLUX.3 Klein, Qwen-Image 2.1, Ideogram 4.6 or Krea 2 model.')}`}
                {!!pick.start && ` ${t('Followed from {0}% of the steps on: the frame is laid out without it.', Math.round(pick.start * 100))}`}
                {pick.turn && ` ${t('Takes turns: each picture of the batch follows one such reference.')}`}
                {klein && (pick.kind === 'character' || pick.kind === 'face') && ` ${t('Dark skin of a drawn character can come out lighter: name its color in the prompt.')}`}
                {way?.words && ` ${t('Added to the prompt: “{0}”', way.words)}`}
              </p>
            </div>
          </div>
        )
      })}
    </div>
  )
}
