import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The picture's own size and how large it is shown, as a small chip over the canvas. */
export function SizeChip({ width, height, scale, className }: { width: number; height: number; scale: number; className?: string }) {
  if (!width || !height || !scale) return null
  return (
    <span
      data-size-chip
      title={t('The picture is {0} × {1} pixels, shown at {2}%', width, height, Math.round(scale * 100))}
      className={cn(
        'pointer-events-none flex h-6 items-center gap-1.5 rounded-md border bg-popover px-2 text-xs tabular-nums shadow-elevation-1',
        className,
      )}
    >
      <span className="text-muted-foreground">{t('{0} × {1}', width, height)}</span>
      <span aria-hidden className="text-faint">
        ·
      </span>
      <span>{Math.round(scale * 100)}%</span>
    </span>
  )
}
