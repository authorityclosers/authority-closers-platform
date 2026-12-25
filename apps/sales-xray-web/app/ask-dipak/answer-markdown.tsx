import { Fragment, type ReactNode } from "react";
import { AnswerBlock, type AskFn } from "./answer-blocks";
import css from "./chat.module.css";

/**
 * The model's answer as a person reads it in ChatGPT: paragraphs, bold,
 * italics, bullet and numbered lists, short headings (owner, 12 Dec 2026:
 * "ChatGPT jaisa"). React escapes every piece of text, so nothing the
 * model writes becomes HTML. Approved lessons never come through here.
 */
export function AnswerMarkdown({
  text,
  onAsk,
  answered,
}: {
  text: string;
  onAsk?: AskFn;
  /** The person's next message in the chat, if there is one. */
  answered?: string;
}) {
  return (
    <div className={css.md}>
      {pieces(text).map((piece, index) =>
        piece.fence !== undefined ? (
          piece.fence.startsWith("sx-") ? (
            <AnswerBlock
              key={index}
              kind={piece.fence.slice(3)}
              body={piece.text}
              open={piece.open}
              onAsk={onAsk}
              answered={answered}
            />
          ) : (
            <span key={index} className={css.mdCode}>
              {piece.text}
            </span>
          )
        ) : (
          tidy(piece.text)
            .split(/\n{2,}/)
            .map((block) => block.replace(/^\n+|\n+$/g, ""))
            .filter(Boolean)
            .map((block, inner) => (
              <Block key={`${index}-${inner}`} block={block} />
            ))
        ),
      )}
    </div>
  );
}

type Piece = { text: string; fence?: string; open?: boolean };

/** Text and fenced blocks in order; a fence still arriving is "open". */
function pieces(raw: string): Piece[] {
  const text = raw.replace(/\r\n?/g, "\n");
  const out: Piece[] = [];
  const fence = /```([\w-]*)[^\S\n]*\n?([\s\S]*?)(```|$)/g;
  let at = 0;
  for (const match of text.matchAll(fence)) {
    if (match.index > at) out.push({ text: text.slice(at, match.index) });
    out.push({
      text: match[2].replace(/\n$/, ""),
      fence: match[1].toLowerCase(),
      open: match[3] !== "```",
    });
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

const BULLET = /^\s*(?:[-*•])\s+/;
const NUMBER = /^\s*(\d{1,2})[.)]\s+/;
const HEADING = /^\s*#{1,4}\s+/;

function Block({ block }: { block: string }) {
  const lines = block.split("\n");
  if (lines.every((line) => BULLET.test(line)))
    return (
      <ul className={css.mdList}>
        {lines.map((line, index) => (
          <li key={index}>{inline(line.replace(BULLET, ""))}</li>
        ))}
      </ul>
    );
  if (lines.every((line) => NUMBER.test(line)))
    return (
      <ol
        className={css.mdList}
        start={Number(lines[0].match(NUMBER)?.[1] ?? 1)}
      >
        {lines.map((line, index) => (
          <li key={index}>{inline(line.replace(NUMBER, ""))}</li>
        ))}
      </ol>
    );
  if (lines.length === 1 && HEADING.test(lines[0]))
    return (
      <strong className={css.mdHeading}>
        {inline(lines[0].replace(HEADING, ""))}
      </strong>
    );
  // A list that follows a lead-in line in the same block.
  const firstItem = lines.findIndex(
    (line) => BULLET.test(line) || NUMBER.test(line),
  );
  if (
    firstItem > 0 &&
    lines
      .slice(firstItem)
      .every((line) => BULLET.test(line) || NUMBER.test(line))
  )
    return (
      <>
        <Block block={lines.slice(0, firstItem).join("\n")} />
        <Block block={lines.slice(firstItem).join("\n")} />
      </>
    );
  return (
    <span className={css.mdPara}>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 && <br />}
          {inline(HEADING.test(line) ? line.replace(HEADING, "") : line)}
        </Fragment>
      ))}
    </span>
  );
}

const INLINE = /(\*\*[^*\n]+?\*\*|__[^_\n]+?__|\*[^*\s][^*\n]*?\*|`[^`\n]+`)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((piece, index) => {
    if (/^\*\*[^*]+\*\*$/.test(piece) || /^__[^_]+__$/.test(piece))
      return <strong key={index}>{piece.slice(2, -2)}</strong>;
    if (/^\*[^*]+\*$/.test(piece))
      return <em key={index}>{piece.slice(1, -1)}</em>;
    if (/^`[^`]+`$/.test(piece))
      return <span key={index}>{piece.slice(1, -1)}</span>;
    return <Fragment key={index}>{piece}</Fragment>;
  });
}

/** While the reply is still arriving, hide a marker that has not closed yet. */
function tidy(text: string) {
  let out = text.replace(/\r\n?/g, "\n");
  if ((out.match(/\*\*/g)?.length ?? 0) % 2 === 1)
    out = out.replace(/\*\*(?![\s\S]*\*\*)/, "");
  return out.replace(/(^|\s)\*(?=\S[^*\n]*$)/, "$1");
}
