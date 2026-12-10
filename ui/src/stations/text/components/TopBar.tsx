import {
  Brush,
  Eye,
  EyeOff,
  Grid3x3,
  MousePointerClick,
  PenTool,
  Plus,
  ScanSearch,
  Spline,
} from 'lucide-react'

import { useStore } from '@/stations/text/store'
import { Button } from '@/components/ui/button'
import { Slider, ToggleGroup, Tooltip } from '@/components/ui/controls'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

/** A label that a narrow window leaves out: the icon and its tooltip stay. */
function Wide({ children }: { children: React.ReactNode }) {
  return <span className="hidden xl:inline">{children}</span>
}

/** The tools for picking text, and what is done with the result. */
export function TopBar() {
  const session = useStore((state) => state.session)
  const mode = useStore((state) => state.mode)
  const setMode = useStore((state) => state.setMode)
  const showFound = useStore((state) => state.showFound)
  const setShowFound = useStore((state) => state.setShowFound)
  const reach = useStore((state) => state.reach)
  const setReach = useStore((state) => state.setReach)
  const brush = useStore((state) => state.brush)
  const setBrush = useStore((state) => state.setBrush)
  const findAgain = useStore((state) => state.findAgain)
  const resultVersion = useStore((state) => state.resultVersion)
  const apply = useStore((state) => state.apply)
  const node = useStore((state) => state.node)
  const hasResult = resultVersion !== null

  return (
    // In NyxDiffusion the name, undo, Keep and Close are in the top bar of the page.
    <header className="flex h-10 shrink-0 items-center gap-2 border-b bg-card px-3">
      <div className={cn('flex items-center gap-2', !session && 'pointer-events-none opacity-40')}>
        <ToggleGroup
          value={mode}
          onValueChange={setMode}
          items={[
            { value: 'new', label: <><MousePointerClick /> <Wide>{t('Select')}</Wide></>, hint: t('A click selects one line, and only it') },
            { value: 'add', label: <><Plus /> <Wide>{t('Add a line')}</Wide></>, hint: t('A click adds one more line, with a number of its own') },
            {
              value: 'extend',
              label: <><Spline /> <Wide>{t('Extend')}</Wide></>,
              hint: t('A click joins a missed letter or a second word to the active line'),
            },
            {
              value: 'brush',
              label: <><Brush /> <Wide>{t('Brush')}</Wide></>,
              hint: t('Paint over what has to go together with the letters of the active line'),
            },
            {
              value: 'path',
              label: <><PenTool /> <Wide>{t('Path')}</Wide></>,
              hint: t('Drag a line for the new text of the active line to follow, from its start to its end'),
            },
            {
              value: 'warp',
              label: <><Grid3x3 /> <Wide>{t('Warp')}</Wide></>,
              hint: t('Drag the points of a grid to bend the new letters of the active line, as over a bump or a fold'),
            },
          ]}
        />
        <Tooltip content="Look for text over the whole image again">
          <Button variant="ghost" size="sm" onClick={() => void findAgain()}>
            <ScanSearch /> <Wide>{t('Find text')}</Wide>
          </Button>
        </Tooltip>
        <Tooltip content={showFound ? 'Hide what the search found' : 'Show what the search found'}>
          <Button variant="ghost" size="icon-sm" onClick={() => setShowFound(!showFound)} aria-label={t('Show what was found')}>
            {showFound ? <Eye /> : <EyeOff />}
          </Button>
        </Tooltip>
        {mode === 'brush' ? (
          <Tooltip content="The size of the brush, on the screen">
            <div className="flex w-36 items-center gap-2 text-xs text-muted-foreground">
              <span>{t('Size')}</span>
              <Slider value={[brush]} min={2} max={60} step={1} onValueChange={(values) => setBrush(values[0])} />
            </div>
          </Tooltip>
        ) : (
          <Tooltip content="How far from a click the letters are looked for">
            <div className="flex w-32 items-center gap-2 text-xs text-muted-foreground">
              <span>{t('Reach')}</span>
              <Slider value={[reach]} min={0.1} max={1} step={0.05} onValueChange={(values) => setReach(values[0])} />
            </div>
          </Tooltip>
        )}
      </div>

      <div className="ml-auto flex items-center gap-1.5">
        {node ? (
          <span className="mr-2 text-xs text-muted-foreground">
            {t('Kept in the node: run the workflow to apply it.')}</span>
        ) : (
          <Tooltip content="The result becomes the image, to go on with the next text">
            <Button variant="secondary" size="sm" disabled={!hasResult} onClick={() => void apply()}>
              {t('Use as the image')}</Button>
          </Tooltip>
        )}
      </div>
    </header>
  )
}
