import type { Job } from '@/types'

/** The station a job's work belongs to: its item in the rail says how far the job is. What is
 * prepared on the side (the next batch's text, an installation) is said nowhere in the rail. */
const PLACE: Partial<Record<Job['kind'], string>> = {
  sheet: 'compose',
  like: 'compose',
  go_on: 'compose',
  finish: 'compose',
  card_pictures: 'compose',
  matrix: 'compare',
  repaint: 'fix',
  extend: 'fix',
  redraw: 'fix',
  instruct: 'fix',
  adjust: 'fix',
  portrait: 'fix',
  addon_tool: 'fix',
  video: 'video',
  video_upscale: 'video',
  video_smooth: 'video',
  audio: 'audio',
  mesh: 'mesh',
  merge_save: 'merge',
  lora_extract: 'merge',
}

/** The share done, in whole percents, of the job that runs at a station; null when none does. */
export function shareAt(station: string, jobs: Job[]): number | null {
  const job = jobs.find((one) => one.state === 'running' && PLACE[one.kind] === station)
  return job ? Math.round(Math.min(1, Math.max(0, job.progress)) * 100) : null
}
