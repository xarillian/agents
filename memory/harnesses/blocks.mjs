export function textEvent(kind, content) {
  return content ? [{ kind, content }] : [];
}

export function textOf(content) {
  if (typeof content === "string") return content;
  return (content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}
