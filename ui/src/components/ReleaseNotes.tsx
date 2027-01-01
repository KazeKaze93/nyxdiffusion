import { blocksOf, notesFor, type Piece } from '@/lib/releaseNotes'

const Line = ({ pieces }: { pieces: Piece[] }) =>
  pieces.map((piece, index) =>
    piece.kind === 'bold' ? (
      <strong key={index} className="font-semibold">{piece.text}</strong>
    ) : piece.kind === 'code' ? (
      <code key={index} className="rounded bg-sunken px-1">{piece.text}</code>
    ) : piece.kind === 'link' ? (
      <a key={index} href={piece.url} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">{piece.text}</a>
    ) : (
      piece.text
    ),
  )

/** The notes of a release, in the page's language or in English where it has no other: their marks are drawn, anything else is plain text. */
export function ReleaseNotes({ notes, others }: { notes: string; others?: Record<string, string> }) {
  const { text, lang } = notesFor(notes, others)
  return (
    <div lang={lang} className="flex max-w-xl flex-col gap-2 break-words text-xs leading-relaxed text-muted-foreground">
      {blocksOf(text).map((block, index) =>
        block.kind === 'list' && block.from !== undefined ? (
          <ol key={index} start={block.from} className="flex list-decimal flex-col gap-1 pl-5">
            {block.items.map((item, at) => <li key={at}><Line pieces={item} /></li>)}
          </ol>
        ) : block.kind === 'list' ? (
          <ul key={index} className="flex list-disc flex-col gap-1 pl-4">
            {block.items.map((item, at) => <li key={at}><Line pieces={item} /></li>)}
          </ul>
        ) : block.kind === 'heading' ? (
          <h4 key={index} className="pt-1 font-semibold text-foreground"><Line pieces={block.pieces} /></h4>
        ) : (
          <p key={index}><Line pieces={block.pieces} /></p>
        ),
      )}
    </div>
  )
}
