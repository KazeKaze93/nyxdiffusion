import { useState, type ReactNode } from 'react'
import { useAssetStyles } from '../assetStyles'
import { numberIn, sortOf } from '../objects'
import { firstLook, inked, painted, STRENGTH } from '../regionKinds'
import { bubbleLine, chosenKey, useStore, worded } from '../store'
import type { Region } from '../types'
import { word } from '../words'
import { ListDetail } from '@/components/Hint'
import { t } from '@/lib/i18n'
import { FillSelect, KindSelect, LookRow, ShapeGrid, useWords } from './choices'
import { Button, ColorField, Icon, IconButton, Select, Slider, Toggle } from './controls'
import { BubblesLook, CaptionLook, EffectsLook } from './Looks'
import { MarkGrid } from './MarksBar'
import { TextBox } from './TextBox'

/** The head of what is picked: what it is, and what can be done with it whole. */
function Head({ title, id, order }: { title: string; id: string; order?: { at: number; of: number; region: string } }) {
  const { choose, duplicate, remove, orderRegion } = useStore.getState()
  return (
    <div className="flex items-center gap-0.5 border-t border-cl-border pt-2">
      <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-cl-text">{title}</h3>
      {order && (
        <>
          <IconButton label={t('Bring forward')} disabled={order.at === order.of - 1} onClick={() => orderRegion(order.region, order.at + 1)}>
            <Icon>
              <path d="M8 13V3.500M4 7.500l4-4 4 4" />
            </Icon>
          </IconButton>
          <IconButton label={t('Send back')} disabled={order.at === 0} onClick={() => orderRegion(order.region, order.at - 1)}>
            <Icon>
              <path d="M8 3v9.500M4 8.500l4 4 4-4" />
            </Icon>
          </IconButton>
        </>
      )}
      <IconButton label={t('Duplicate (Ctrl+D)')} onClick={() => duplicate(id)}>
        <Icon>
          <rect x="2.500" y="2.500" width="8" height="8" rx="1" />
          <path d="M5.500 13.500h7a1 1 0 0 0 1-1v-7" />
        </Icon>
      </IconButton>
      <IconButton label={t('Delete (Del)')} onClick={() => remove(id)}>
        <Icon>
          <path d="M3 4.500h10M6.500 4.500V3h3v1.500M4.500 4.500l.7 8.500h5.600l.7-8.500" />
        </Icon>
      </IconButton>
      <IconButton label={t('Back to the settings of all lettering')} onClick={() => choose(null)}>
        <Icon>
          <path d="M4 4l8 8M12 4l-8 8" />
        </Icon>
      </IconButton>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-cl-border pt-2">
      <div className="text-sm font-semibold text-cl-text">{title}</div>
      {children}
    </div>
  )
}

/** What the text of an area is asked for with, by its kind. */
const ASKS: Partial<Record<Region['kind'], string>> = {
  sfx: t('One effect: BOOM, THUD x3'),
  card: t('Header, then one LABEL: value per line'),
  voice: t('What the speaker outside the panel says'),
}

/** The settings of an area put or drawn by hand. */
function AreaPanel({ region, at, of }: { region: Region; at: number; of: number }) {
  const options = useStore((state) => state.options)
  const { changeRegion, undoShape, render, reshape } = useStore.getState()
  const fontOf = useAssetStyles(options)
  const moods = useWords('mood')
  const set = (change: Partial<Region>, draw = true) => changeRegion(region.id, change, draw)
  const lettered = region.kind === 'text' || region.kind === 'sfx'
  const filled = region.kind === 'text' && region.fill !== 'none'
  const color = (key: 'ink' | 'body' | 'line' | 'color', label: string, hint: string) => (
    <ColorField
      label={label}
      hint={hint}
      value={region[key] ?? 'auto'}
      onDraft={(next) => set({ [key]: next === 'auto' ? undefined : next }, false)}
      onCommit={(next) => set({ [key]: next === 'auto' ? undefined : next })}
    />
  )
  const strength = painted(region.kind) && (region.kind !== 'censor' || region.look === 'mosaic' || region.look === 'blur' || region.look === 'ghost') ? STRENGTH[region.kind] : undefined
  const { template } = region
  return (
    <>
      <Head title={sortOf(region)} id={`area:${region.id}`} order={{ at, of, region: region.id }} />
      {worded(region) && <TextBox key={region.id} id={`area:${region.id}`} label={t('Text')} placeholder={ASKS[region.kind] ?? t('Text for this area')} />}
      {region.kind === 'mark' && <MarkGrid picked={region.text} onPick={(symbol) => { set({ text: symbol }); useStore.getState().useMark(symbol) }} />}
      <KindSelect
        label={t('What it is')}
        value={region.kind}
        onChange={(kind) => set({ kind, look: firstLook(kind), ...(inked(kind) ? {} : { color: undefined }) })}
      />
      <LookRow kind={region.kind} value={region.look} onChange={(look) => set({ look })} />
      {strength && (
        <Slider label={strength.label} hint={strength.hint} unit="percent" value={Math.round((region.scale ?? 1) * 100)} min={30} max={400} step={10} usual={100} onChange={(value) => set({ scale: value / 100 }, false)} onCommit={() => void render()} />
      )}
      {(region.kind === 'censor' || region.kind === 'tone') && (
        <Slider label={t('Edge hardness')} hint={t('How sharp the edge is: 100 is a hard edge')} unit="percent" value={Math.round((1 - (region.soft ?? 0)) * 100)} min={0} max={100} step={5} usual={100} onChange={(value) => set({ soft: 1 - value / 100 }, false)} onCommit={() => void render()} />
      )}
      {inked(region.kind) && color('color', region.kind === 'mark' ? t('Mark colour') : t('Colour'), region.kind === 'mark' ? t('Auto: white with a dark outline') : t('Auto: black'))}
      {(region.kind === 'tone' || (region.kind === 'lines' && region.look === 'speed') || (region.kind === 'censor' && region.look === 'ghost')) && (
        <Slider
          label={t('Angle')}
          hint={region.kind === 'censor' ? t('Which way the copies trail: 0 to the right, 90 down') : t('Which way the pattern runs')}
          unit="degrees" value={region.rotation ?? 0} min={-90} max={90} step={5} usual={0}
          onChange={(value) => set({ rotation: value }, false)}
          onCommit={() => void render()}
        />
      )}
      {template && <ShapeGrid value={template.shape} onChange={(shape) => reshape(region.id, { shape })} />}
      {template && template.shape !== 'soft' && (
        <>
          <Toggle checked={template.tail !== 'none'} onChange={(on) => reshape(region.id, { tail: on ? 'down-left' : 'none' })} label={t('Tail')} />
          <p className="-mt-1 text-2xs leading-snug text-cl-muted">
            {template.shape === 'message' ? t('A phone message has a hook at its corner instead of a tail.') : t('Drag the dot at the end of the tail to the speaker\'s mouth. Drag it into the bubble for no tail.')}
          </p>
        </>
      )}
      {region.kind === 'text' && <FillSelect label={t('What the text sits on')} value={region.fill} onChange={(fill) => set({ fill })} />}
      {filled && color('body', t('Fill colour'), t('Auto: the colour of the kind of bubble'))}
      {filled && region.fill !== 'soft' && (
        <>
          {color('line', t('Outline colour'), t('Auto: dark on a light bubble, light on a dark one'))}
          <Slider label={t('Outline width')} hint={t('How thick the outline is; 0 for none')} unit="percent" value={Math.round((region.line_width ?? 1) * 100)} min={0} max={600} step={25} usual={100} onChange={(value) => set({ line_width: value / 100 }, false)} onCommit={() => void render()} />
        </>
      )}
      {lettered && options && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Select label={t('Font')} value={region.font ?? ''} options={['', ...options.fonts]} nameOf={(font) => font || t('As all text')} fontOf={fontOf} onChange={(font) => set({ font: font || undefined })} />
            <Select
              label={t('Mood')} value={region.mood ?? ''} options={['', ...options.moods.filter((mood) => mood !== 'custom')]}
              nameOf={(mood) => (mood ? word(mood) : t('As all text'))}
              detail={(mood) => (mood ? <ListDetail entry={moods?.[mood]} /> : null)}
              onChange={(mood) => set({ mood: mood || undefined })}
            />
          </div>
          {color('ink', t('Text colour'), t('Auto: as all text'))}
        </>
      )}
      {lettered && region.shapes.some((shape) => shape.type === 'stroke') && <Toggle checked={region.follow === true} onChange={(follow) => set({ follow })} label={t('Write along the brush stroke')} />}
      {lettered && region.follow === true && <Toggle checked={region.flip === true} onChange={(flip) => set({ flip })} label={t('Turn the text round')} />}
      {(lettered || region.kind === 'mark') && (
        <>
          <Slider label={region.kind === 'mark' ? t('Size') : t('Font size')} hint={t('Against the largest that fits')} unit="percent" value={Math.round((region.scale ?? 1) * 100)} min={30} max={300} step={5} usual={100} onChange={(value) => set({ scale: value / 100 }, false)} onCommit={() => void render()} />
          {region.follow !== true && (
            <Slider
              label={region.rotation === undefined && region.kind === 'sfx' ? t('Tilt of the text (random)') : t('Tilt of the text')}
              unit="degrees" value={region.rotation ?? 0} min={-180} max={180} step={1} usual={0}
              onChange={(value) => set({ rotation: value }, false)}
              onCommit={() => void render()}
            />
          )}
          {region.follow !== true && region.rotation !== undefined && region.kind === 'sfx' && (
            <Button variant="quiet" onClick={() => set({ rotation: undefined })}>{t('Back to a random tilt')}</Button>
          )}
        </>
      )}
      {!template && region.shapes.length > 1 && (
        <div>
          <Button variant="quiet" onClick={() => undoShape(region.id)} title={t('Undo the last change drawn in this area')}>{t('Undo stroke')}</Button>
        </div>
      )}
    </>
  )
}

/** A bubble found in the art: its text and its own largest font, then the look all bubbles share. */
function FoundPanel({ bubble }: { bubble: number }) {
  const size = useStore((state) => bubbleLine(state, bubble).size)
  const usual = useStore((state) => Number(state.settings.bubble_size) || 9)
  const has = useStore((state) => bubbleLine(state, bubble).text !== '')
  const { setLineSize } = useStore.getState()
  return (
    <>
      <Head title={t('Bubble {0}', bubble + 1)} id={`bubble:${bubble}`} />
      <TextBox key={bubble} id={`bubble:${bubble}`} label={t('Text')} placeholder={t('What is said in this bubble')} />
      {has && (
        <>
          <Toggle checked={size !== null} onChange={(own) => setLineSize(bubble, own ? usual : null)} label={t('A font size of its own')} />
          {size !== null && <LineSize bubble={bubble} size={size} />}
        </>
      )}
      <Group title={t('Look of all bubbles')}>
        <BubblesLook />
      </Group>
    </>
  )
}

function LineSize({ bubble, size }: { bubble: number; size: number }) {
  // The text it is written in is changed once the slider is let go.
  const [draft, setDraft] = useState<number | null>(null)
  return (
    <Slider
      label={t('Largest font')} hint={t('Largest font size tried in this bubble')} unit="height" value={draft ?? size} min={1} max={30} step={0.5} onChange={setDraft}
      onCommit={() => {
        if (draft !== null) useStore.getState().setLineSize(bubble, draft)
        setDraft(null)
      }}
    />
  )
}

/** The panel of what is picked. */
export function ObjectPanel() {
  const key = useStore(chosenKey)
  const regions = useStore((state) => state.slots[state.source]?.regions)
  const caption = useStore((state) => state.caption !== '')
  const effect = useStore((state) => state.slots[state.source]?.items.some((item) => item.id === state.selected) ?? false)
  const at = regions?.findIndex((region) => `area:${region.id}` === key) ?? -1
  if (!key) return null
  if (at >= 0 && regions) return <AreaPanel region={regions[at]} at={at} of={regions.length} />
  if (key === 'caption')
    return (
      <>
        <Head title={t('Caption')} id={key} />
        <TextBox id={key} label={t('Text')} placeholder={t('Text on the art, outside the bubbles.')} autoFocus={!caption} />
        <CaptionLook />
      </>
    )
  if (numberIn(key, 'sfx') >= 0)
    return (
      <>
        <Head title={t('Effect')} id={key} />
        <TextBox key={key} id={key} label={t('Text')} placeholder={t('One effect: BOOM, THUD x3')} autoFocus={!effect} />
        <Group title={t('Look of all effects')}>
          <EffectsLook />
        </Group>
      </>
    )
  if (numberIn(key, 'bubble') >= 0) return <FoundPanel bubble={numberIn(key, 'bubble')} />
  return null
}
