import type { Picture } from '@/types'

/** Whether a picture of the tray can go on a comic page: a page kept from Letter is not put into a page. */
export const pageable = (picture: Picture) => !picture.params.page && picture.params.fixed !== 'letter'
