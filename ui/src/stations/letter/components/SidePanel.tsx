import { useRef, useState } from 'react'
import { HintScope, HintStrip } from '@/components/Hint'
import { t } from '@/lib/i18n'
import { useAssetSheet } from '../assetStyles'
import { lineFates } from '../lines'
import { objectsOf } from '../objects'
import { chosenKey, useStore } from '../store'
import type { SectionId } from '../types'
import { word } from '../words'
import { BubblesField } from './BubblesField'
import { Button, Section, Segmented } from './controls'
import { AllTextLook, BubblesLook, CaptionLook, EffectsLook } from './Looks'
import { MarksBar } from './MarksBar'
import { ObjectList } from './ObjectList'
import { ObjectPanel } from './ObjectPanel'
import { PageSection } from './PageSection'

type FieldName = 'text' | 'caption' | 'sfx'

/** Every text at once: a line per bubble, the caption, a line per effect. For a script written
 * elsewhere; a single text is typed in its object. */
function AllAtOnce() {
  const fields = {
    text: useStore((state) => state.text),
    caption: useStore((state) => state.caption),
    sfx: useStore((state) => state.sfx),
  }
  const spill = useStore((state) => Boolean(state.settings.spill))
  const slot = useStore((state) => state.slots[state.source])
  const areas = useRef<Record<FieldName, HTMLTextAreaElement | null>>({ text: null, caption: null, sfx: null })
  const [help, setHelp] = useState(false)
  const { setField, render } = useStore.getState()
  const bar = (name: FieldName, label: string) => (
    <MarksBar
      label={label}
      target={() => areas.current[name]}
      value={fields[name]}
      onChange={(next) => setField(name, next)}
      onClear={() => {
        setField(name, '')
        void render()
      }}
    />
  )
  const field = (name: FieldName, label: string, hint: string) => (
    <div className="flex flex-col gap-1">
      <div className="text-xs text-cl-muted">{label}</div>
      <div>
        {bar(name, label)}
        <textarea
          ref={(element) => {
            areas.current[name] = element
          }}
          aria-label={label}
          value={fields[name]}
          rows={2}
          placeholder={hint}
          spellCheck={false}
          onChange={(event) => setField(name, event.target.value)}
          onBlur={() => void render()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void render()
          }}
          className="block w-full resize-y rounded-b border border-cl-border bg-cl-raised px-2 py-1.5 text-sm placeholder:text-faint"
        />
      </div>
    </div>
  )
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="text-xs text-cl-muted">{t('Bubbles')}</div>
        <div>
          {bar('text', t('Bubbles'))}
          <BubblesField
            value={fields.text}
            fates={lineFates(fields.text, slot?.applied || null, slot?.items ?? [], slot?.bubbles.length ?? 0, spill)}
            onChange={(value) => setField('text', value)}
            onBlurCommit={() => void render()}
            onCtrlEnter={() => void render()}
            placeholder={t('One line per bubble. An empty line leaves a bubble empty.')}
            rows={5}
            flatTop
            textareaRef={(element) => {
              areas.current.text = element
            }}
          />
        </div>
      </div>
      {field('caption', t('Caption'), t('Text on the art, outside the bubbles.'))}
      {field('sfx', t('Sound effects'), t('One per line: SLAP, THUD x3.'))}
      <div>
        <Button variant="quiet" active={help} onClick={() => setHelp(!help)}>
          {t('Signs for breaks and sizes')}
        </Button>
      </div>
      {help && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-2xs leading-snug text-cl-muted">
          <dt><code>|</code></dt>
          <dd>{t('starts a new line inside a bubble.')}</dd>
          <dt><code>[6]</code></dt>
          <dd>{t('at the start of a line sets the largest font for that bubble, % of image height.')}</dd>
          <dt><code>*word*</code></dt>
          <dd>{t('makes a word bigger.')}</dd>
          <dt><code>THUD x3</code></dt>
          <dd>{t('stacks an effect three times.')}</dd>
        </dl>
      )}
    </>
  )
}

/** The settings of all lettering, with nothing picked. */
function General() {
  const settings = useStore((state) => state.settings)
  const open = useStore((state) => state.open)
  const [mode, setMode] = useState<'look' | 'texts'>('look')
  const { setOpen, moveEffects } = useStore.getState()
  const fold = (id: SectionId) => (value: boolean) => setOpen(id, value)
  return (
    <>
      <div className="border-t border-cl-border pt-3">
        <Segmented
          value={mode}
          options={[
            { value: 'look', label: t('Look of the text') },
            { value: 'texts', label: t('All texts at once') },
          ]}
          onChange={setMode}
        />
      </div>
      {mode === 'texts' ? (
        <AllAtOnce />
      ) : (
        <>
          <Section id="cl-bubbles" title={t('Bubbles')} summary={String(settings.font ?? '')} open={open.bubbles} onToggle={fold('bubbles')}>
            <BubblesLook />
          </Section>
          <Section id="cl-caption" title={t('Caption')} summary={word(String(settings.placement ?? ''))} open={open.caption} onToggle={fold('caption')}>
            <CaptionLook />
          </Section>
          <Section
            id="cl-sfx"
            title={t('Sound effects')}
            summary={String(settings.sfx_font ?? '')}
            open={open.sfx}
            onToggle={fold('sfx')}
            actions={
              <Button variant="quiet" onClick={moveEffects} title={t('Put the effects somewhere else')}>
                {t('Shuffle')}
              </Button>
            }
          >
            <EffectsLook />
          </Section>
          <Section
            id="cl-all"
            title={t('All text')}
            summary={settings.uppercase ? t('Capitals') : undefined}
            open={open.all}
            onToggle={fold('all')}
          >
            <AllTextLook />
          </Section>
        </>
      )}
    </>
  )
}

/** The panel on the right: the objects of the picture, and under them the settings of the one
 * picked, or of all lettering while none is. The panels tool of a comic page has the page's. */
export function SidePanel() {
  const options = useStore((state) => state.options)
  const open = useStore((state) => state.open.objects)
  const picked = useStore((state) => chosenKey(state) !== null)
  const panels = useStore((state) => state.source === 'page' && state.tool === 'panels')
  const count = useStore((state) => {
    const slot = state.slots[state.source]
    return slot ? objectsOf(slot, state.text, Boolean(state.settings.spill)).length : 0
  })
  // The fonts and the shapes of the marks, for the lists and the buttons to draw with.
  useAssetSheet(options)
  if (!options) return null
  return (
    <HintScope>
      <aside className="relative flex w-80 shrink-0 flex-col border-l border-cl-border bg-cl-surface">
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          {panels ? (
            <PageSection />
          ) : (
            <>
              <Section id="cl-objects" title={t('Objects')} summary={String(count)} open={open} onToggle={(value) => useStore.getState().setOpen('objects', value)}>
                <ObjectList />
              </Section>
              {picked ? <ObjectPanel /> : <General />}
            </>
          )}
        </div>
        <HintStrip className="mx-3 mb-2" />
      </aside>
    </HintScope>
  )
}
