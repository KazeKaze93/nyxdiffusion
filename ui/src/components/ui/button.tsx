import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

/** The keyboard's focus, one look for all: a full ring with a gap, so that it shows on the
 * orange button and beside a blue frame too. */
export const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card'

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
          'bg-primary font-semibold text-primary-foreground shadow-elevation-1 hover:bg-primary-hover active:shadow-none active:brightness-95 disabled:bg-disabled disabled:brightness-100 aria-disabled:bg-disabled aria-disabled:brightness-100',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent active:bg-selected disabled:bg-disabled aria-disabled:bg-disabled',
        outline:
          'border border-input bg-transparent hover:bg-accent hover:text-accent-foreground active:bg-selected disabled:border-input/50 disabled:bg-disabled aria-disabled:border-input/50 aria-disabled:bg-disabled',
        // aria-pressed: a tool in use, the grey of every chosen mode.
        ghost:
          'hover:bg-accent hover:text-accent-foreground active:bg-selected aria-pressed:bg-selected aria-pressed:text-selected-foreground disabled:!bg-transparent disabled:!text-disabled-foreground aria-disabled:!bg-transparent aria-disabled:!text-disabled-foreground aria-pressed:disabled:!bg-disabled',
        destructive: 
          'border border-destructive/60 text-destructive hover:bg-destructive hover:text-destructive-foreground active:brightness-95 disabled:border-input/50 disabled:bg-disabled disabled:text-disabled-foreground disabled:brightness-100 aria-disabled:border-input/50 aria-disabled:bg-disabled aria-disabled:brightness-100',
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
  ...props
}: React.ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'button'
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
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

export { Button, ReasonButton }
