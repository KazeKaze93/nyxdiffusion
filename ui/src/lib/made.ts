import { api } from '@/api'
import { t } from '@/lib/i18n'
import { fail, useStore } from '@/store'
import type { Picture } from '@/types'

/* How a video or a sound was made: what it is called, its settings as a text, and what of them is
 * no longer here when they are taken again. */

type Params = Picture['params'] & { family?: string; fps?: number; frames?: number; lora?: string; language?: string; key?: string; bpm?: number; meter?: string; speaker?: string; words?: string }
export const paramsOf = (one: Picture) => one.params as Params

/** What a video is called: by the file it came from, or its seed where it has one. */
export function filmTitle(film: Picture) {
  const { edit, imported, seed } = film.params
  return edit ? t('Edited video') : imported ? t('Video {0}', imported) : seed === undefined ? t('Video') : t('Video, seed {0}', String(seed))
}

/** The same in a line under its picture. */
export function filmLabel(film: Picture) {
  const { edit, imported, seed } = film.params
  return edit ? t('edited') : imported ? imported : seed === undefined ? '' : `${t('seed')} ${seed}`
}

/** What a file saved of a video is called, without its ending. */
export function filmFile(film: Picture) {
  const { imported, seed } = film.params
  return imported ? imported.replace(/\.[^.]*$/, '') : seed === undefined ? 'film' : `film-${seed}`
}

/** Whether a video was made by a video model from words: not edited, moved in Fix or brought in. */
export const madeByModel = (film: Picture) => {
  const { model, edit, motion, warp_loop, portrait, imported } = film.params
  return !!model && !edit && !motion && !warp_loop && !portrait && !imported
}

const line = (parts: [string, unknown][]) =>
  parts.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([name, value]) => `${name}: ${value}`).join(', ')

/** All the data of a video in the A1111 family's way of writing, as it is kept in the PNG of its
 * first frame (nyxdiffusion/video.py `describe`). */
export function filmParameters(film: Picture) {
  const params = paramsOf(film)
  const { enlarged, smoothed, keys } = params
  const cached = (params.sampling as { easycache?: { reuse_threshold?: number } } | undefined)?.easycache?.reuse_threshold
  return [params.prompt ?? '', line([
    ['Steps', params.steps],
    ['Seed', params.seed],
    ['Size', `${params.width ?? film.width}x${params.height ?? film.height}`],
    ['Model', params.model],
    ['Frames', film.video?.frames ?? params.frames],
    ['FPS', film.video?.fps ?? params.fps],
    ['Seconds', params.seconds],
    ['Fast LoRA', params.fast ? params.lora || 'yes' : ''],
    ...(params.loras_on ?? []).flatMap((one): [string, unknown][] => [
      one.half ? [`LoRA half of ${one.name}`, `${one.half} noise only`] : [`LoRA files of ${one.name}`, one.files.length > 1 ? one.files.join(' + ') : ''],
      [`LoRA layers of ${one.name}`, one.layers && `${one.layers[0]} of ${one.layers[1]}`],
    ]),
    ['EasyCache', cached === undefined ? '' : params.skipped === undefined ? cached : `${cached}, ${params.skipped} steps skipped`],
    ['Enlarged', enlarged && `x${enlarged.scale} by ${enlarged.model}`],
    [smoothed?.slow ? 'Slow motion' : 'Smoothed', smoothed && `x${smoothed.times} frames by ${smoothed.model}`],
    ['Stretch', keys && `${keys.part + 1} of ${keys.of}`],
  ])].join('\n')
}

/** The same of a sound (nyxdiffusion/audio.py `describe`): the words of a song after its style. */
export function soundParameters(sound: Picture) {
  const params = paramsOf(sound)
  const quoted = (value?: string) => (value && /[,:\n]/.test(value) ? JSON.stringify(value) : value)
  return [params.prompt ?? '', ...(params.lyrics ? ['', params.lyrics] : []), line([
    ['Steps', params.steps],
    ['Seed', params.seed],
    ['Model', params.model],
    ['Seconds', params.seconds],
    ['BPM', params.bpm],
    ['Key', params.key],
    ['Language', params.language],
    ['Meter', params.meter],
    ['Speaker', params.speaker],
    ['Voice', quoted(params.voice)],
    ['Voice sample', params.sample],
  ])].join('\n')
}

/** The answer of the library for a picture, video or sound. Never the browser's own copy: the address
 * of a small picture is kept for good, and one deleted since would be answered as if it were here. */
export const askLibrary = (id: string) => fetch(api.imageUrl(id, 'thumb'), { cache: 'no-store' })

/** Which of the pictures, videos and sounds named by id are gone from the library. One that cannot
 * be asked for now counts as here. */
export async function goneOf(ids: (string | undefined)[]): Promise<Set<string>> {
  const asked = [...new Set(ids.filter((id): id is string => !!id))]
  const there = await Promise.all(asked.map((id) => askLibrary(id).then((answer) => answer.status !== 404, () => true)))
  return new Set(asked.filter((_, index) => !there[index]))
}

/** Said when the settings of a video or a sound were taken into the form, as with pictures. */
export function saidTaken(missing: string[], back: () => void) {
  const notice = missing.length ? t('Prompt and settings taken. No longer here: {0}.', missing.join(', ')) : t('Prompt and settings taken.')
  const run = () => {
    try {
      back()
      useStore.setState({ notice: '', noticeUndo: null })
    } catch (error) {
      fail(error)
    }
  }
  useStore.setState({ error: '', notice, noticeUndo: { notice, run } })
}
