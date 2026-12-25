import { useEffect } from 'react'
import { ArrowLeftRight, Lock, LockOpen } from 'lucide-react'

import { Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { madeFor } from '@/lib/loras'
import { RATIOS, hold, inRatio, ratioName, ratioOf, recommended, type Size } from '@/lib/sizes'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'

const TOOL =
  'flex size-8 shrink-0 items-center justify-center rounded-md border border-input outline-none hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring'
const said = ({ width, height }: Size) => `${width} × ${height}`

/** Under Width and Height: the sides swapped, their shape held, a usual shape, and a size the
 * model is made for. */
export function SizeTools() {
  const options = useStore((state) => state.options)
  const request = useStore((state) => state.request)
  const checkpoints = useStore((state) => state.models.checkpoints)
  const held = useStore((state) => state.heldSize)
  useEffect(() => {
    void useStore
      .getState()
      .readModels('checkpoints')
      .catch(() => undefined)
  }, [])
  if (!options || !request) return null
  const now = { width: request.width, height: request.height }
  const model = request.model || options.model
  const family = options.modelDefaults?.[model]
  const mine = options.checkpointDefaults?.[model]
  const own = mine?.width && mine?.height ? { width: mine.width, height: mine.height } : family ? { width: family.width, height: family.height } : null
  const sizes = recommended(madeFor(options, model, checkpoints ?? []).base, own, options.limits)
  // Held, the shape follows: alongside() sees that the size came from elsewhere.
  const put = (size: Size) => useStore.getState().setRequest({ width: size.width, height: size.height })
  const shape = ratioName(now)
  const fitting = sizes.find((size) => size.width === now.width && size.height === now.height)
  return (
    <div role="group" aria-label={t('Size tools')} className="flex min-w-0 items-center gap-2">
      <button type="button" aria-label={t('Swap width and height')} title={t('Swap width and height')} className={cn(TOOL, 'text-muted-foreground')} onClick={() => put({ width: now.height, height: now.width })}>
        <ArrowLeftRight className="size-4" aria-hidden />
      </button>
      <button
        type="button"
        aria-pressed={!!held}
        aria-label={t('Lock the aspect ratio')}
        title={t('Lock the aspect ratio: change one side and the other follows')}
        className={cn(TOOL, held ? 'bg-chosen-soft text-chosen-text' : 'text-muted-foreground')}
        onClick={() => useStore.setState({ heldSize: held ? null : hold(now) })}
      >
        {held ? <Lock className="size-4" aria-hidden /> : <LockOpen className="size-4" aria-hidden />}
      </button>
      <Select
        label={t('Aspect ratio')}
        className="h-8 min-w-0 flex-1 bg-background px-2"
        value={shape}
        items={[...(shape ? [] : [{ value: '', label: t('Own ratio') }]), ...RATIOS.map((name) => ({ value: name as string, label: name as string }))]}
        onValueChange={(name) => name && name !== shape && put(inRatio(now, ratioOf(name), options.limits))}
      />
      {sizes.length > 0 && (
        <Select
          label={t('Model sizes')}
          className="h-8 min-w-0 flex-[1.6] bg-background px-2"
          value={fitting ? said(fitting) : ''}
          items={[...(fitting ? [] : [{ value: '', label: t('Model sizes') }]), ...sizes.map((size) => ({ value: said(size), label: said(size) }))]}
          onValueChange={(name) => {
            const size = sizes.find((one) => said(one) === name)
            if (size) put(size)
          }}
        />
      )}
    </div>
  )
}
