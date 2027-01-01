import { Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useDeleteModels } from '@/lib/deleteModels'
import { t } from '@/lib/i18n'
import { useStore } from '@/store'
import type { Deletable, FileKind, ModelKind } from '@/types'

/** The kinds the shelf has a list of. */
export const LISTED = ['checkpoints', 'loras', 'embeddings']
/** Where a file of no model's folder lies. */
const ELSEWHERE = ['kit', 'fonts', 'hdris', 'other', '']

const plain = (path: string) => path.replace(/\\/g, '/').toLowerCase()

/** `Delete` of a model that is here, wherever it is shown: what the shelf does, with its questions and its Undo. */
export function DeleteModel({ kind, entry, onGone }: { kind: FileKind; entry: Deletable; onGone?: () => void }) {
  const deleting = useDeleteModels(kind, [entry], () => onGone?.())
  return (
    <>
      <Button variant="destructive" size="sm" className="shrink-0 self-start" busy={deleting.busy} aria-label={t('Delete {0}', entry.name)} title={t('Into the Recycle Bin, with its preview and its settings file.')} onClick={() => deleting.remove([entry])}>
        <Trash2 aria-hidden /> {t('Delete')}
      </Button>
      {deleting.dialog}
    </>
  )
}

/** The same for a file known by its path alone. One of a listed kind is deleted under the name it has there,
 * which the work in progress and the form know it by. */
export function DeleteFile({ kind, path, onGone }: { kind: string; path: string; onGone?: () => void }) {
  const models = useStore((state) => (LISTED.includes(kind) ? state.models[kind as ModelKind] : undefined))
  // A diffusion model that makes pictures is listed among the checkpoints.
  const shelf = useStore((state) => (kind === 'diffusion_models' ? state.models.checkpoints : undefined))
  if (!path || ELSEWHERE.includes(kind)) return null
  const entry = [...(models ?? []), ...(shelf ?? [])].find((one) => one.path && plain(one.path) === plain(path))
  const name = path.split(/[\\/]/).pop() ?? path
  return <DeleteModel kind={entry?.kind ?? (kind as FileKind)} entry={entry ?? { name: name.replace(/\.[^.]+$/, ''), file: path, path }} onGone={onGone} />
}
