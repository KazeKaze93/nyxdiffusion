import { ListDetail, Hinted } from '@/components/Hint'
import { useStore as usePage } from '@/store'
import { t } from '@/lib/i18n'
import { bubbleShapes, BUBBLE_SHAPES } from '../geometry'
import { KINDS, LOOKS } from '../regionKinds'
import type { BubbleShape, Region, RegionKind, RegionLook } from '../types'
import { word } from '../words'
import { Segmented, Select } from './controls'

/** What the lettering tool's lists mean, from NyxDiffusion's descriptions. */
export const useWords = (list: string) => usePage((state) => state.options?.descriptions?.tools.lettering?.[list])

const FILLS: { value: Region['fill']; label: string }[] = [
  { value: 'none', label: t('On the art') },
  { value: 'light', label: t('Light bubble') },
  { value: 'dark', label: t('Dark bubble') },
  { value: 'black', label: t('Black') },
  { value: 'gray', label: t('Grey message') },
  { value: 'blue', label: t('Blue message') },
  { value: 'soft', label: t('Soft patch') },
]
const fillName = (value: string) => FILLS.find((entry) => entry.value === value)?.label ?? value

/** What the area's text sits on. `drawn`: only the fills of a bubble. */
export function FillSelect({ value, onChange, drawn, label }: { value: Region['fill']; onChange: (fill: Region['fill']) => void; drawn?: boolean; label?: string }) {
  const words = useWords('fill')
  const name = t('What the text sits on')
  return (
    <Hinted hint={{ name, value: fillName(value), entry: words?.[value] }}>
      <Select
        label={label}
        ariaLabel={name}
        value={value}
        options={FILLS.map((entry) => entry.value).filter((fill) => !drawn || fill !== 'none')}
        nameOf={fillName}
        onChange={(fill) => onChange(fill as Region['fill'])}
        detail={(fill) => <ListDetail entry={words?.[fill]} />}
      />
    </Hinted>
  )
}

const kindName = (kind: string) => KINDS.find((entry) => entry.value === kind)?.label ?? kind

/** What an area is for, from a list: there are too many to lay out in a row. */
export function KindSelect({ value, onChange, label }: { value: RegionKind; onChange: (kind: RegionKind) => void; label?: string }) {
  const words = useWords('area')
  const name = t('What the area is for')
  return (
    <Hinted hint={{ name, value: kindName(value), entry: words?.[value] }}>
      <Select
        label={label}
        ariaLabel={name}
        value={value}
        options={KINDS.map((entry) => entry.value)}
        nameOf={kindName}
        onChange={(kind) => onChange(kind as RegionKind)}
        detail={(kind) => <ListDetail entry={words?.[kind]} />}
      />
    </Hinted>
  )
}

/** How the kind looks, where it has looks to choose from. */
export function LookRow({ kind, value, onChange }: { kind: RegionKind; value: RegionLook | undefined; onChange: (look: RegionLook) => void }) {
  const looks = LOOKS[kind]
  if (!looks) return null
  return <Segmented<RegionLook> compact value={value ?? looks[0].value} options={looks} onChange={onChange} />
}

/** A bubble's shape, drawn small. */
export function ShapeIcon({ shape }: { shape: BubbleShape }) {
  return (
    <svg viewBox="0 0 48 36" width="36" height="27" fill="none" stroke="currentColor" strokeWidth="1.500" strokeLinejoin="round" strokeDasharray={shape === 'soft' ? '2 3' : undefined} aria-hidden="true">
      {bubbleShapes({ shape, tail: 'none', box: [6, 6, 42, 28] }).map((part, index) => (
        <polygon key={index} points={part.points.map((point) => point.join(',')).join(' ')} />
      ))}
    </svg>
  )
}

/** Every shape a bubble can have, as pictures. */
export function ShapeGrid({ value, onChange }: { value: BubbleShape; onChange: (shape: BubbleShape) => void }) {
  return (
    <div role="group" aria-label={t('Bubble shape')} className="grid grid-cols-4 gap-1 xl:grid-cols-6">
      {BUBBLE_SHAPES.map((shape) => (
        <button
          key={shape}
          type="button"
          title={word(shape)}
          aria-label={word(shape)}
          aria-pressed={shape === value}
          onClick={() => onChange(shape)}
          className={`flex h-9 items-center justify-center rounded border ${shape === value ? 'border-cl-accent bg-cl-accent/20 text-cl-accent-text' : 'border-cl-border text-cl-muted hover:border-cl-muted hover:text-cl-text'}`}
        >
          <ShapeIcon shape={shape} />
        </button>
      ))}
    </div>
  )
}
