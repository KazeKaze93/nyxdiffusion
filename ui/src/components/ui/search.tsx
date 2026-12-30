import { useRef, type ComponentProps, type Ref } from 'react'
import { Search, X } from 'lucide-react'

import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** The field of every search: the glass at its beginning, a cross at its end that clears it once there
 * is something in it and leaves the caret in it. `className` is the field's, `wrapClass` places it. */
export function SearchField({ value, onChange, wrapClass, className, inputRef, ...rest }: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'ref'> & {
  value: string
  onChange: (words: string) => void
  wrapClass?: string
  inputRef?: Ref<HTMLInputElement>
}) {
  const wrap = useRef<HTMLDivElement>(null)
  return (
    <div ref={wrap} className={cn('relative min-w-0', wrapClass)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        type="search"
        spellCheck={false}
        {...rest}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          'h-8 w-full min-w-0 rounded-md border border-input bg-sunken text-sm outline-none transition-colors placeholder:text-placeholder hover:border-foreground/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden',
          className,
          'pl-8',
          value ? 'pr-8' : 'pr-1.5', // empty, the hint has the room of the cross
        )}
      />
      {value && (
        <button
          type="button"
          aria-label={t('Clear search')}
          title={t('Clear search')}
          onClick={() => {
            onChange('')
            wrap.current?.querySelector('input')?.focus()
          }}
          className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  )
}
