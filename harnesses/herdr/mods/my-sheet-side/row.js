// Strip leading status glyphs/spinners ("✦  Working", "⠋ - Thinking") and Codex's "[ ! ] " / "[ . ] " markers.
// Preserves leading brackets/quotes ("[web] login") and ordinary emojis ("🔴 login"), except known status marks.
export const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

export function agentTitle(tab, lead, terminal) {
  const labeled = clean(terminal?.labels?.["agent.title"]);
  if (lead?.app === "antigravity" && labeled) return labeled;
  const prog = lead?.program?.name;
  const live = clean(lead?.title);
  // Test the raw title before clean() strips a leading ~ or / on path titles.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const hasCustomTitle = live && live !== (lead?.terminal ?? lead?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
  // Prefer the agent's live title over the tab name so in-agent renames update the row.
  return hasCustomTitle ? live : (tab?.name || prog || "");
}

export function rowDisplay(agent, rawTitle, { showSpace = true } = {}) {
  const name = rawTitle && !/^\d+$/.test(rawTitle) ? rawTitle : (agent.program?.name || agent.space_name || rawTitle || "");
  const where = agent.tab_name && !/^\d+$/.test(agent.tab_name) ? agent.tab_name : agent.address;
  const subtitle = (showSpace ? [agent.space_name, where] : [where]).filter(Boolean).join(" \u00b7 ");
  return { name, subtitle };
}
