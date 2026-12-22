import type { Picture } from '@/types'

/** What a picture of the library dragged onto a comic page carries: its id. */
export const PICTURE_DRAG = 'application/x-nyxdiffusion-picture'

/** Whether a picture of the tray can go on a comic page: a page kept from Letter is not put into a page. */
export const pageable = (picture: Picture) => !picture.params.page && picture.params.fixed !== 'letter'
