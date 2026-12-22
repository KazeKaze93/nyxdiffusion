import { useEffect, useState, type ComponentType } from 'react'
import { Brush, Clapperboard, Crop, Download, Droplet, Expand, Grid3x3, Hand, Layers, MessageSquareText, Palette, Puzzle, Repeat2, ScanFace, Scissors, Shapes, SlidersHorizontal, Sparkles, Spline, Sun, Type, WandSparkles } from 'lucide-react'

import { useFaceMissing } from '@/components/KitInstall'
import { Tooltip, TooltipProvider } from '@/components/ui/controls'
import { shown, TOOL_GROUP, type ToolGroup, type ToolId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore, type FixTool } from '@/store'
import type { FixAddonTool } from '@/types'
import { t } from '@/lib/i18n'

/** Every tool of Fix: its name, a line of what it does, and its sign. */
export const FIX_TOOLS: Record<ToolId, { label: string; hint: string; icon: ComponentType<{ className?: string }> }> = {
  anatomy: { label: t('Anatomy'), hint: t('Fingers, limbs, eyes, teeth: mark the spot and pick the tool'), icon: Hand },
  text: { label: t('Text'), hint: t('Replace unreadable text on clothes, signs and equipment'), icon: Type },
  repaint: { label: t('Repaint'), hint: t('Any spot: paint over it and say what should be there'), icon: Brush },
  extend: { label: t('Extend'), hint: t('Extend the picture on any side: the model draws the new margins'), icon: Expand },
  redraw: { label: t('Redraw'), hint: t('The whole picture again, with a new prompt: new light and colours, or a new scene'), icon: Repeat2 },
  instruct: { label: t('Change'), hint: t('Say what to change, as to a person: "make it night", "turn her head", "a red coat". An edit model draws it'), icon: MessageSquareText },
  light: { label: t('Relight'), hint: t('Relight the picture from any side, with any colour. An edit model can make the lighting realistic.'), icon: Sun },
  colour: { label: t('Colour'), hint: t('A black-and-white photo coloured by a model'), icon: Palette },
  face: { label: t('Face'), hint: t('A video in which the face follows a video of your own: expressions, eyes, mouth and head movements'), icon: ScanFace },
  adjust: { label: t('Adjust'), hint: t('Tone, colour and sharpness, the way a photo editor does it: no model'), icon: SlidersHorizontal },
  frame: { label: t('Frame'), hint: t('Crop, straighten, rotate and flip. Crop to fit the subject in a site\'s required shape'), icon: Crop },
  motion: { label: t('Motion'), hint: t('A looping video from a still: the camera moves using picture depth, without a model'), icon: Clapperboard },
  warp: { label: t('Warp'), hint: t('Pins on a cut-out part: drag them to change a pose by hand, or make a looping video from poses. No model'), icon: Spline },
  pixel: { label: t('Pixel art'), hint: t('Large pixels and a few colours, as old games drew them. No model'), icon: Grid3x3 },
}

/** The signs a tool of an add-on may name (nyxdiffusion/addons.py ICONS); any other: a puzzle piece. */
export const ADDON_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  brush: Brush, wand: WandSparkles, sparkles: Sparkles, palette: Palette, scissors: Scissors, layers: Layers, sun: Sun, droplet: Droplet, grid: Grid3x3, shapes: Shapes,
}
const NO_ADDONS: FixAddonTool[] = []

/** The three groups of the tools (lib/layout.ts TOOL_GROUP), each with its caption. */
export const TOOL_GROUPS: [ToolGroup, string][] = [
  ['mend', t('Fix with a model')],
  ['change', t('Change with a model')],
  ['hand', t('By hand, no model')],
]

/** Below this width of the window the palette shows the signs alone, the names in tips. */
export const FOLD_WIDTH = 1240

function useNarrow(width: number) {
  const query = `(max-width: ${width - 1}px)`
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return
    const change = () => setNarrow(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return narrow
}

/** The tools of Fix, at the left of the picture: all of them in sight, in their groups, in the
 * setup's order within each group. */
export function FixPalette() {
  const fixTool = useStore((state) => state.fixTool)
  const setup = useStore((state) => state.options?.setup)
  const { setFixTool } = useStore.getState()
  const narrow = useNarrow(FOLD_WIDTH)
  const addons = useStore((state) => state.options?.fixAddons) ?? NO_ADDONS
  // The tools that cannot work before their model is installed: a sign says so before they are opened.
  const waits: Partial<Record<FixTool, boolean>> = {
    colour: useStore((state) => state.options?.colour_models?.length === 0),
    instruct: useStore((state) => state.options?.instruct?.models.length === 0),
    face: !!useFaceMissing(),
  }
  const order = shown('fixTools', setup) as ToolId[]
  type Entry = { id: FixTool; label: string; hint: string; icon: ComponentType<{ className?: string }> }
  const groups: [string, Entry[]][] = TOOL_GROUPS.map(([group, caption]) => [caption, order.filter((id) => TOOL_GROUP[id] === group).map((id) => ({ id, ...FIX_TOOLS[id] }))] as [string, Entry[]])
  // The tools the add-ons that are on bring, in a group of their own after the three.
  groups.push([t('From add-ons'), addons.map((tool) => ({ id: tool.tool, label: tool.label, hint: tool.description || t('From the add-on “{0}”.', tool.addon), icon: ADDON_ICONS[tool.icon] ?? Puzzle }))])
  const filled = groups.filter(([, entries]) => entries.length > 0)

  return (
    // The tips of the narrow palette need a provider of their own: the page has none around it.
    <TooltipProvider delayDuration={300}>
    <div
      role="group"
      aria-label={t('Tool of the Fix station')}
      className={cn('scroll-thin flex shrink-0 flex-col overflow-y-auto border-r bg-card py-2', narrow ? 'w-[52px] items-center px-1.5' : 'w-[148px] px-2')}
    >
      {filled.map(([caption, entries], index) => (
        <div key={caption} className={cn('flex flex-col gap-0.5', index > 0 && 'mt-2')}>
          {narrow ? (
            index > 0 && <span aria-hidden className="mx-auto mb-2 h-px w-6 bg-divider" />
          ) : (
            <span className="px-2 pb-1 text-2xs text-muted-foreground">{caption}</span>
          )}
          {entries.map(({ id, label, hint, icon: Icon }) => {
            const pressed = fixTool === id
            const button = (
              <button
                key={id}
                type="button"
                aria-pressed={pressed}
                aria-label={narrow ? label : undefined}
                title={narrow ? undefined : waits[id] ? `${hint}\n${t('Its model is not installed yet.')}` : hint}
                onClick={() => setFixTool(id)}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-2 rounded-md text-sm outline-none transition-colors duration-instant focus-visible:ring-2 focus-visible:ring-ring/60',
                  narrow ? 'w-9 justify-center' : 'w-full px-2 text-left',
                  pressed ? 'bg-selected font-medium text-selected-foreground shadow-elevation-1' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                {!narrow && <span className="min-w-0 flex-1 truncate">{label}</span>}
                {!narrow && waits[id] && <Download role="img" aria-label={t('its model is not installed')} className="size-3 shrink-0 text-faint" />}
              </button>
            )
            return narrow ? (
              <Tooltip key={id} content={`${label}: ${hint}`} side="right">
                {button}
              </Tooltip>
            ) : (
              button
            )
          })}
        </div>
      ))}
    </div>
    </TooltipProvider>
  )
}
