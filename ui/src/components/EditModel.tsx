import { KitInstall } from '@/components/KitInstall'
import { Field, Select } from '@/components/ui/controls'
import { t } from '@/lib/i18n'
import { modelName, plainName } from '@/lib/modelName'

/** The edit model of a tool that asks one: a list of several, a line with the only one, or the
 * way to install one. The names are those people know; the file is told beside or on hover. */
export function EditModel({ models, value, onChange }: { models: string[]; value: string; onChange: (model: string) => void }) {
  if (!models.length) return <KitInstall id="edit" />
  if (models.length === 1)
    return (
      <p data-edit-model className="flex items-baseline justify-between gap-2 text-xs" title={models[0]}>
        <span className="text-muted-foreground">{t('Edit model')}</span>
        <span className="min-w-0 truncate">{modelName(models[0])}</span>
      </p>
    )
  return (
    <Field label={t('Edit model')}>
      <Select label={t('Edit model')} value={value} onValueChange={onChange} options={models}
        renderOption={(file) => (
          <span title={file}>{modelName(file)}{modelName(file) !== plainName(file) && <span className="text-muted-foreground"> {plainName(file)}</span>}</span>
        )} />
    </Field>
  )
}
