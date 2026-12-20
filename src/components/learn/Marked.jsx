import { inlineMarks } from '../../lib/learn/explanation'

/**
 * A sentence from the explanation, with the two marks the prompt allows:
 * `code` and **strong**. Everything else is text, so a model cannot inject
 * markup (src/lib/learn/explanation.js, inlineMarks).
 */
export default function Marked({ text }) {
  return inlineMarks(text).map((part, i) => {
    if (part.type === 'code') {
      return (
        <code key={i} className="type-data text-foreground bg-surface-2 rounded-chip px-1 break-words">
          {part.text}
        </code>
      )
    }
    if (part.type === 'strong') {
      return (
        <strong key={i} className="font-semibold text-foreground">
          {part.text}
        </strong>
      )
    }
    return <span key={i}>{part.text}</span>
  })
}
