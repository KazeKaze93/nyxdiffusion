import { useEffect, useState, type ComponentType } from 'react'
import { Bandage, Brush, Clapperboard, Crop, Download, Droplet, Expand, Grid3x3, Hand, Layers, MessageSquareText, Palette, PanelLeftClose, PanelLeftOpen, Puzzle, Repeat2, ScanFace, Scissors, Shapes, SlidersHorizontal, Sparkles, Spline, Sun, Type, WandSparkles } from 'lucide-react'

import { useFaceMissing } from '@/components/KitInstall'
import { Tooltip, TooltipProvider } from '@/components/ui/controls'
import { shown, TOOL_GROUP, type ToolGroup, type ToolId } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { useStore, type FixTool } from '@/store'
import type { FixAddonTool } from '@/types'
import { t } from '@/lib/i18n'

/** Every tool of Fix: its name, a line of what it does, and its sign. */
export const FIX_TOOLS: Record<ToolId, { label: string; hint: string; icon: ComponentType<{ className?: string }> }> = {
  anatomy: { label: t('Anatomy'), hint: t('Fingers, limbs, eyes and teeth'), icon: Hand },
  text: { label: t('Text'), hint: t('New words in place of broken lettering'), icon: Type },
  repaint: { label: t('Inpaint'), hint: t('Redraw a painted spot by a prompt'), icon: Brush },
  retouch: { label: t('Retouch'), hint: t('Spots, uneven tones and rough texture, by brush'), icon: Bandage },
  extend: { label: t('Outpaint'), hint: t('New margins on any side'), icon: Expand },
  redraw: { label: t('img2img'), hint: t('The whole picture again, by a prompt'), icon: Repeat2 },
  instruct: { label: t('Change'), hint: t('Say what to change in plain words'), icon: MessageSquareText },
  light: { label: t('Relight'), hint: t('New light from any side'), icon: Sun },
  colour: { label: t('Colorize'), hint: t('Colour for a black-and-white photo or line art'), icon: Palette },
  adjust: { label: t('Adjust'), hint: t('Tone, colour and sharpness'), icon: SlidersHorizontal },
  frame: { label: t('Crop'), hint: t('Crop, straighten, rotate and flip'), icon: Crop },
  pixel: { label: t('Pixel art'), hint: t('Large pixels and few colours'), icon: Grid3x3 },
  motion: { label: t('Motion'), hint: t('A looping video from a still'), icon: Clapperboard },
  warp: { label: t('Puppet warp'), hint: t('Bend a part with pins'), icon: Spline },
  face: { label: t('LivePortrait'), hint: t('The face follows a video of yours'), icon: ScanFace },
}

/** The signs a tool of an add-on may name (nyxdiffusion/addons.py ICONS); any other: a puzzle piece. */
export const ADDON_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  brush: Brush, wand: WandSparkles, sparkles: Sparkles, palette: Palette, scissors: Scissors, layers: Layers, sun: Sun, droplet: Droplet, grid: Grid3x3, shapes: Shapes,
}
const NO_ADDONS: FixAddonTool[] = []

/** The groups of the tools by what one comes to do (lib/layout.ts TOOL_GROUP), each with its caption. */
export const TOOL_GROUPS: [ToolGroup, string][] = [
  ['mend', t('Fixing')],
  ['change', t('Transform')],
  ['hand', t('Editing')],
  ['move', t('Animation')],
]

/** Below this width of the window the palette shows the signs alone, the names in tips. */
export const FOLD_WIDTH = 1240
const FOLD_KEY = 'nyxdiffusion.fixPalette.folded'

export function useNarrow(width: number) {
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
  const small = useNarrow(FOLD_WIDTH)
  // Folded by hand: kept across reloads. A small window folds it anyway.
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLD_KEY) === '1')
  const narrow = small || folded
  const fold = () => {
    if (folded) localStorage.removeItem(FOLD_KEY)
    else localStorage.setItem(FOLD_KEY, '1')
    setFolded(!folded)
  }
  const addons = useStore((state) => state.options?.fixAddons) ?? NO_ADDONS
  // The tools that cannot work before their model is installed: a sign says so before they are opened.
  const waits: Partial<Record<FixTool, boolean>> = {
    instruct: useStore((state) => state.options?.instruct?.models.length === 0),
    face: !!useFaceMissing(),
  }
  const order = shown('fixTools', setup) as ToolId[]
  type Entry = { id: FixTool; label: string; hint: string; icon: ComponentType<{ className?: string }> }
  const groups: [string, Entry[]][] = TOOL_GROUPS.map(([group, caption]) => [caption, order.filter((id) => TOOL_GROUP[id] === group).map((id) => ({ id, ...FIX_TOOLS[id] }))] as [string, Entry[]])
  // The tools the add-ons that are on bring, in a group of their own after these.
  groups.push([t('From add-ons'), addons.map((tool) => ({ id: tool.tool, label: tool.label, hint: tool.description || t('From the add-on “{0}”.', tool.addon), icon: ADDON_ICONS[tool.icon] ?? Puzzle }))])
  const filled = groups.filter(([, entries]) => entries.length > 0)

  return (
    // The tips of the narrow palette need a provider of their own: the page has none around it.
    <TooltipProvider delayDuration={300}>
    <div className={cn('flex shrink-0 flex-col border-r bg-card', narrow ? 'w-[52px] items-center' : 'w-[148px]')}>
    <div role="group" aria-label={t('Tool of the Fix station')} className={cn('scroll-thin flex min-h-0 w-full flex-1 flex-col overflow-y-auto overflow-x-hidden py-2', narrow ? 'items-center' : 'px-2')}>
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
                  'flex h-8 shrink-0 items-center gap-2 rounded-md text-sm outline-none transition-colors duration-instant focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring',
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
      {!small && (
        <button type="button" aria-expanded={!folded} aria-label={folded ? t('Show the names of the tools') : t('Fold the list of tools')} title={folded ? t('Show the names of the tools') : t('Fold the list of tools')} onClick={fold}
          className={cn('m-2 flex h-7 shrink-0 items-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring', narrow ? 'w-9 justify-center' : 'w-7 justify-center self-end')}>
          {folded ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
        </button>
      )}
    </div>
    </TooltipProvider>
  )
}
