import { useEffect } from 'react'

import animePicture from '@/assets/starters/anime.webp'
import animaPicture from '@/assets/starters/anima.webp'
import editPicture from '@/assets/starters/edit.webp'
import kreaPicture from '@/assets/starters/krea.webp'
import lightPicture from '@/assets/starters/light.webp'
import photoPicture from '@/assets/starters/photo.webp'
import { TourHint, TourOffer } from '@/components/Tour'
import { KitInstall } from '@/components/KitInstall'
import { KitsTogether } from '@/components/KitsTogether'
import { Select } from '@/components/ui/controls'
import { shortSize } from '@/lib/civitai'
import { t } from '@/lib/i18n'
import { KIT_WORDS, STARTERS, STARTER_KITS, cardTitle, choicesOf, shownOf, type StarterId } from '@/lib/kits'
import { cn } from '@/lib/utils'
import { useStore } from '@/store'
import { QUIET_LINK } from '@/stations/civitai/CivitaiStation'
import type { KitId } from '@/types'

/** Each picture was made by the model it stands for. */
const PICTURES: Partial<Record<KitId, string>> = { anima: animaPicture, anime: animePicture, photo: photoPicture, krea: kreaPicture, edit: editPicture, light: lightPicture }

const baseName = (path: string) => path.split(/[\\/]/).at(-1) ?? path

/** Whether the ready models are offered: there is none here, or the only ones here are the first
 * files of a set still being fetched, which cannot run without the rest. */
export function useStarting(): boolean {
  const models = useStore((state) => state.options?.models)
  const kits = useStore((state) => state.kits)
  const downloads = useStore((state) => state.downloads)
  const asked = downloads.some((job) => STARTER_KITS.some((id) => id === job.kit))
  const empty = models?.length === 0
  const wanted = !kits && (empty || asked)
  useEffect(() => {
    if (wanted) void useStore.getState().readKits()
  }, [wanted])
  if (!models) return false
  if (empty) return true
  if (!asked || !kits) return false
  const parts = kits
    .filter((kit) => !kit.ready && STARTER_KITS.some((id) => id === kit.id) && downloads.some((job) => job.kit === kit.id))
    .flatMap((kit) => kit.files.map((file) => file.name))
  return models.every((name) => parts.includes(baseName(name)))
}

/** One card: what it is for, the model shown, and the others it offers in a list. A tick goes along
 * to the model chosen: a card stands for one. */
function StarterCard({ card, tall }: { card: StarterId; tall?: boolean }) {
  const kits = useStore((state) => state.kits)
  const shown = useStore((state) => shownOf(card, state))
  const picked = useStore((state) => state.kitsPicked)
  const ids = choicesOf(card, kits)
  const choose = (next: string) => {
    const id = next as KitId
    const { chooseKit, pickKits } = useStore.getState()
    chooseKit(card, id)
    if (ids.some((one) => picked.includes(one))) pickKits([...picked.filter((one) => !ids.includes(one)), ...(kits?.find((kit) => kit.id === id)?.ready ? [] : [id])])
  }
  const kitOf = (id: string) => kits?.find((kit) => kit.id === id)
  const choice = kits && ids.length > 1 && (
    <Select
      label={t('Model')}
      value={shown}
      options={[...ids]}
      onValueChange={choose}
      renderOption={(id) => kitOf(id)?.name ?? id}
      detail={(id) => (
        <span className="text-xs leading-snug text-muted-foreground">
          {[kitOf(id)?.ready ? t('Installed') : id === ids[0] ? t('Recommended') : '', shortSize(kitOf(id)?.size ?? 0)].filter(Boolean).join(' · ')}. {KIT_WORDS[id as KitId].about}
        </span>
      )}
    />
  )
  return (
    <article data-starter={card} className="flex flex-col overflow-hidden rounded-lg border bg-card">
      {PICTURES[shown] ? (
        <img src={PICTURES[shown]} alt="" className={cn('aspect-[2/1] w-full object-cover object-[50%_20%]', tall && 'xl:aspect-[9/10] xl:max-h-[46vh] xl:object-center')} />
      ) : (
        // A picture of another model would be taken for this one's. The place is kept: the card does not jump.
        <div className={cn('flex aspect-[2/1] w-full items-center justify-center border-b bg-muted px-4 text-center text-xs text-muted-foreground', tall && 'xl:aspect-[9/10] xl:max-h-[46vh]')}>{t('No example picture')}</div>
      )}
      <KitInstall id={shown} starter title={cardTitle(card)} choice={choice || undefined} className="flex-1 p-4" />
    </article>
  )
}

/** The models to start with, each with a picture made by it and its installer. `tall`: all of them in
 * a row where the window has the width, their pictures as high as it allows. */
export function StarterCards({ tall }: { tall?: boolean }) {
  return (
    <div data-tour="models" className={tall ? 'grid grid-cols-2 gap-4 xl:grid-cols-5' : 'grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]'}>
      {STARTERS.map((id) => (
        <StarterCard key={id} card={id} tall={tall} />
      ))}
    </div>
  )
}

/** In place of the styles while there is no model: a few that work at once, each by one button. */
export function Starters() {
  return (
    <section aria-label={t('Choose a model to start with')} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">{t('Choose a model to start with')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('Pictures are made by a model, and there is none here yet. Download one of these: its settings are filled in by themselves.')}
          </p>
          <TourOffer quiet className="-ml-3 self-start" />
        </div>
        <TourHint steps={['model']} inline />
        <KitsTogether ids={STARTER_KITS} />
        <StarterCards />
        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
          <p>
            {t('Want another one?')}{' '}
            <button type="button" className={QUIET_LINK} onClick={() => useStore.getState().goTo('civitai')}>{t('Find it in Catalog')}</button>
          </p>
          <p>
            {t('Already have models?')}{' '}
            <button type="button" className={QUIET_LINK} onClick={() => useStore.getState().showSettings('modelFolders')}>{t('Add their folder')}</button>
          </p>
        </div>
      </div>
    </section>
  )
}
