import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

/** The keyboard's focus: one thin blue line, which a click does not show. It lies on the edge of
 * the part, over its own frame, so that there are never two frames. */
export const FOCUS = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
/** The same line a little outside: for what is filled with a colour or framed as chosen, where
 * focus and choice must both be seen. */
export const FOCUS_OUT = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/** Off, whether by `disabled` or by `aria-disabled` (a button that still tells its reason). */
const OFF =
  'disabled:cursor-not-allowed disabled:text-disabled-foreground disabled:shadow-none aria-disabled:cursor-not-allowed aria-disabled:text-disabled-foreground aria-disabled:shadow-none'

/* The kinds of button (plan of 2026-12-25, 1.1). Here: the main action (`default`), the usual
   button (`outline`, `secondary`, `ghost`, `destructive`) and the icon of a toolbar (sizes
   `icon`, `icon-sm`, with aria-pressed). The rest have files of their own: a row of a list
   (row.tsx), a chip (chip.tsx), a switch of modes (ToggleGroup), a tile (tile.tsx).
   Orange is for the main action alone, one on a screen. */
const buttonVariants = cva(
  cn(
    "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium transition-colors select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    FOCUS,
    OFF,
  ),
  {
    variants: {
      variant: {
        // Disabled is one look for all (the fill of `disabled`, its text, no hover); a ghost
        // button stays without a fill, as in a toolbar a grey square would read as chosen.
        default:
          'bg-primary font-semibold text-primary-foreground shadow-elevation-1 hover:bg-primary-hover active:shadow-none active:brightness-95 focus-visible:outline-offset-2 disabled:bg-disabled disabled:brightness-100 aria-disabled:bg-disabled aria-disabled:brightness-100',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent active:bg-selected disabled:bg-disabled aria-disabled:bg-disabled',
        outline:
          'border border-input bg-transparent hover:bg-accent hover:text-accent-foreground active:bg-selected aria-pressed:border-chosen aria-pressed:bg-chosen-soft aria-pressed:text-foreground disabled:border-input/50 disabled:bg-disabled aria-disabled:border-input/50 aria-disabled:bg-disabled',
        // aria-pressed: the tool in hand, blue, so that it is not taken for one under the mouse.
        ghost:
          'hover:bg-accent hover:text-accent-foreground active:bg-selected aria-pressed:bg-chosen-soft aria-pressed:text-foreground [&[aria-pressed=true]:not(:disabled)_svg]:text-chosen disabled:!bg-transparent disabled:!text-disabled-foreground aria-disabled:!bg-transparent aria-disabled:!text-disabled-foreground aria-pressed:disabled:!bg-disabled',
        destructive:
          'border border-input text-destructive hover:border-destructive hover:bg-destructive hover:text-destructive-foreground active:brightness-95 disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground disabled:brightness-100 aria-disabled:border-input/50 aria-disabled:bg-disabled aria-disabled:brightness-100',
        link: 'h-auto px-0 text-foreground underline-offset-2 hover:underline',
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 px-2.5 text-xs',
        run: 'h-9 px-4',
        lg: 'h-10 px-4',
        icon: 'size-8',
        'icon-sm': 'size-7',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  busy,
  children,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** What it started is not done yet: a turning ring in the place of its icon, and it takes no
     * second press. Its colours stay, so that it is not taken for one that is off. */
    busy?: boolean
  }) {
  const look = cn(buttonVariants({ variant, size, className }), busy && 'cursor-progress [&>svg:not([data-busy])]:hidden')
  if (asChild) return <Slot.Root data-slot="button" className={look} {...props}>{children}</Slot.Root>
  return (
    <button data-slot="button" className={look} aria-busy={busy || undefined} {...props} onClick={busy ? (event) => event.preventDefault() : props.onClick}>
      {busy && <Loader2 aria-hidden data-busy className="animate-spin" />}
      {children}
    </button>
  )
}

/** A button that is off for a reason: the reason stands under it, the keyboard still reaches it
 * and a screen reader says why. No `reason`: a usual button. */
function ReasonButton({ reason, onClick, className, ...props }: React.ComponentProps<typeof Button> & { reason?: string }) {
  const id = React.useId()
  return (
    <span className={cn('flex min-w-0 flex-col gap-1', className)}>
      <Button
        {...props}
        className="w-full"
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? id : undefined}
        onClick={reason ? (event) => event.preventDefault() : onClick}
      />
      {reason && (
        <span id={id} className="text-xs text-muted-foreground">
          {reason}
        </span>
      )}
    </span>
  )
}

/** The small outlined button as a class, for a button that carries more than a label (a file's
 * label, a trigger, a cell of a grid). */
const SMALL_OUTLINE = buttonVariants({ variant: 'outline', size: 'sm' })
/** The same without a frame, for a dense bar. */
const SMALL_GHOST = buttonVariants({ variant: 'ghost', size: 'sm' })
/** An icon of a toolbar or at the end of a row, quiet until pointed at. */
const ICON_GHOST = cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'text-muted-foreground')

/** A quiet word in a line of text that does something small. */
const QUIET_LINK = cn('text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:text-disabled-foreground', FOCUS)

export { Button, ICON_GHOST, QUIET_LINK, ReasonButton, SMALL_GHOST, SMALL_OUTLINE }
