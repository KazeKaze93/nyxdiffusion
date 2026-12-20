import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

import { cn } from '@/lib/utils'

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:text-disabled-foreground disabled:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // Disabled is one look for all (the fill of `disabled`, its text, no hover); a ghost
        // button stays without a fill, as in a toolbar a grey square would read as chosen.
        default: 'bg-primary text-primary-foreground shadow-elevation-1 hover:bg-primary/90 disabled:bg-disabled',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent disabled:bg-disabled',
        outline: 'border border-input bg-transparent hover:bg-accent hover:text-accent-foreground disabled:border-input/50 disabled:bg-disabled',
        ghost: 'hover:bg-accent hover:text-accent-foreground disabled:bg-transparent',
        destructive: 'bg-destructive/15 text-destructive hover:bg-destructive/25 disabled:bg-disabled',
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

export { Button }
