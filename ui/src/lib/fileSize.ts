/** A size as people read it: whole megabytes, gigabytes with one decimal from 1,000 MB. */
export const fileSize = (bytes: number) => {
  const mb = bytes / (1024 * 1024)
  if (bytes > 0 && mb < 0.95) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`
}
