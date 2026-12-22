import { NumberField } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { BUBBLE_SHAPES } from '../geometry'
import { useStore } from '../store'
import type { BubbleShape, Region, Stamp, Tool } from '../types'
import { FillSelect, KindSelect, LookRow } from './choices'
import { Button, ColorField, Select, Toggle } from './controls'

/** What to do with the tool in hand, in a line. */
const TOOL_HINTS: Record<Tool, string> = {
  off: t('Click an object to pick it, double-click to type in it.'),
  bubble: '',
  brush: '',
  eraser: '',
  panels: t('Click a panel to pick it, drag its image, zoom with the wheel, drag a gutter.'),
  voice: t('Drag out a box for a speaker outside the panel; type what they say.'),
  card: t('Drag out a form; type its header, then one LABEL: value per line.'),
}

/** A bubble's settings in a row: of the picked one, or of the next one the tool puts down. */
function BubbleRow({ stamp, onChange, onTail }: { stamp: Stamp; onChange: (change: Partial<Stamp>) => void; onTail: (on: boolean) => void }) {
  return (
    <>
      <div className="w-32">
        <Select ariaLabel={t('Bubble shape')} value={stamp.shape} options={BUBBLE_SHAPES} onChange={(shape) => onChange({ shape: shape as BubbleShape })} />
      </div>
      {stamp.shape !== 'soft' && <Toggle checked={stamp.tail !== 'none'} onChange={onTail} label={t('Tail')} />}
      <div className="w-32">
        <FillSelect drawn value={stamp.fill} onChange={(fill) => onChange({ fill: fill as Stamp['fill'] })} />
      </div>
      {stamp.fill !== 'soft' && (
        <>
          <ColorField label={t('Outline')} value={stamp.line ?? 'auto'} onDraft={(line) => onChange({ line })} onCommit={(line) => onChange({ line: line === 'auto' ? undefined : line })} />
          <div className="w-32">
            <NumberField label={t('Width, %')} hint={t('How thick the outline is; 0 for none')} min={0} max={600} value={Math.round((stamp.line_width ?? 1) * 100)} onChange={(value) => onChange({ line_width: value / 100 })} />
          </div>
        </>
      )}
      <div className="w-24">
        <NumberField label={t('Tilt, °')} min={-180} max={180} value={Math.round(stamp.angle)} onChange={(angle) => onChange({ angle })} />
      </div>
    </>
  )
}

/** The bubble picked, in the terms of the tool that makes one. */
function PickedBubble({ region }: { region: Region }) {
  const { reshape, changeRegion, transformRegion } = useStore.getState()
  const template = region.template
  if (!template || region.fill === 'none') return null
  const angle = template.angle ?? 0
  return (
    <BubbleRow
      stamp={{ shape: template.shape, tail: template.tail, fill: region.fill, line: region.line, line_width: region.line_width, angle }}
      onTail={(on) => reshape(region.id, { tail: on ? 'down-left' : 'none' })}
      onChange={(change) => {
        if (change.shape) reshape(region.id, { shape: change.shape })
        else if (change.angle !== undefined) transformRegion(region.id, 1, change.angle - angle)
        else changeRegion(region.id, change)
      }}
    />
  )
}

/** The settings of the tool in hand, at the top of the station. */
export function QuickBar() {
  const tool = useStore((state) => state.tool)
  const stamp = useStore((state) => state.stamp)
  const paint = useStore((state) => state.paint)
  const brush = useStore((state) => state.brush)
  const has = useStore((state) => state.slots[state.source] !== null)
  const picked = useStore((state) => state.slots[state.source]?.regions.find((region) => region.id === state.region))
  const { setStamp, setPaint, setBrush, pickRegion } = useStore.getState()
  if (!has) return null
  const width = (
    <div className="w-32">
      <NumberField label={t('Size, %')} hint={t('Width, % of the image\'s shorter side')} min={1} max={30} value={Math.round(brush * 100)} onChange={(value) => setBrush(value / 100)} />
    </div>
  )
  if (tool === 'bubble') return <BubbleRow stamp={stamp} onChange={setStamp} onTail={(on) => setStamp({ tail: on ? 'down-left' : 'none' })} />
  if (tool === 'eraser') return width
  if (tool === 'brush')
    return (
      <>
        <div className="w-36">
          <KindSelect value={paint.kind} onChange={(kind) => setPaint({ kind })} />
        </div>
        <div className="shrink-0">
          <LookRow kind={paint.kind} value={paint.look} onChange={(look) => setPaint({ look })} />
        </div>
        {width}
        {(paint.kind === 'censor' || paint.kind === 'tone') && (
          <div className="w-32">
            <NumberField label={t('Hardness, %')} hint={t('How sharp the edge is: 100 is a hard edge')} min={0} max={100} value={Math.round((1 - paint.soft) * 100)} onChange={(value) => setPaint({ soft: 1 - value / 100 })} />
          </div>
        )}
        {picked && (
          <Button onClick={() => pickRegion(null)} title={t('New area (N): the next thing you draw starts a new area, even on top of the picked one')}>
            {t('New area')}
          </Button>
        )}
      </>
    )
  if (tool === 'off' && picked?.template && picked.fill !== 'none') return <PickedBubble region={picked} />
  return <span className="truncate text-xs text-cl-muted">{TOOL_HINTS[tool]}</span>
}
