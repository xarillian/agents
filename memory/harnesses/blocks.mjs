/** One event when there is something to say, none when the block is empty. */
export function said(kind, content) {
  return content ? [{ kind, content }] : [];
}

/** A message's text, whether it is a bare string or a list of parts; parts that are not text are dropped. */
export function textOf(content) {
  if (typeof content === "string") return content;
  return (content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}
