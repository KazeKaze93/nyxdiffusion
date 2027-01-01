import animaSecond from '@/assets/starters/anima-2.webp'
import animeSecond from '@/assets/starters/anime-2.webp'
import editSecond from '@/assets/starters/edit-2.webp'
import lightSecond from '@/assets/starters/light-2.webp'
import photoSecond from '@/assets/starters/photo-2.webp'
import videoLtx from '@/assets/starters/video-ltx.webp'
import videoPicture from '@/assets/starters/video-picture.webp'
import videoWords from '@/assets/starters/video-words.webp'
import type { KitId } from '@/types'

/** Made by the model of the set, beside the picture its card has. A set without one shows none. */
export const KIT_PICTURES: Partial<Record<KitId, string>> = {
  anima: animaSecond,
  anime: animeSecond,
  photo: photoSecond,
  edit: editSecond,
  light: lightSecond,
  'video-words': videoWords,
  'video-picture': videoPicture,
  'video-ltx': videoLtx,
}
