/** The sign of NyxDiffusion: the letter in the colour of the text, its moon in the
 * colour of the brand, which no theme changes (index.css, --brand). */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="240 160 640 640" className={className} aria-hidden="true">
      <path className="fill-foreground" d="M290 770V254h90l250 370V254h104v516h-90L394 400v370z" />
      <path className="fill-brand" d="M760.6 180A70 70 0 1 0 824.8 276.4A58 58 0 1 1 760.6 180z" />
    </svg>
  )
}
