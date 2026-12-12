#!/usr/bin/env node
// Draws a dependency graph as one self-contained HTML page with an inline SVG.
// usage: node graph.mjs <graph.json> <out.html>
import { readFileSync, writeFileSync } from 'node:fs';

const BOX = { width: 196, height: 30 };
const GAP = { column: 236, row: 42 };
const PAD = 20;
const KINDS = ['ready', 'parked', 'outside'];
const LABEL_ROOM = 24;
const LEGEND_HEIGHT = 40;

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node graph.mjs <graph.json> <out.html>');
  process.exit(2);
}
const graph = JSON.parse(readFileSync(input, 'utf8'));
validate(graph);
place(graph);
writeFileSync(output, page(graph));

function validate({ nodes, edges }) {
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    if (!KINDS.includes(node.kind)) throw new Error(`${node.id}: kind must be one of ${KINDS.join(', ')}`);
  }
  for (const edge of edges) {
    for (const end of [edge.from, edge.to]) {
      if (!ids.has(end)) throw new Error(`edge ${edge.from} -> ${edge.to} names ${end}, which is not a node`);
    }
  }
}

// A node goes one column right of its deepest blocker, so every arrow points right.
// Each connected group of issues gets its own band of rows, and inside a band a node
// sits near the average row of its blockers, which keeps a chain on one line.
function place({ nodes, edges }) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const blockers = new Map(nodes.map((node) => [node.id, []]));
  const neighbours = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    blockers.get(edge.to).push(edge.from);
    neighbours.get(edge.from).push(edge.to);
    neighbours.get(edge.to).push(edge.from);
  }
  assignColumns(nodes, byId, blockers);

  let bandTop = 0;
  for (const group of connectedGroups(nodes, neighbours)) {
    let bandBottom = bandTop;
    const lastColumn = Math.max(...group.map((node) => node.col));
    for (let col = 0; col <= lastColumn; col++) {
      const wanted = (node) => {
        const rows = blockers.get(node.id).map((id) => byId.get(id).row).filter((row) => row !== undefined);
        return rows.length ? rows.reduce((sum, row) => sum + row, 0) / rows.length : -1;
      };
      let row = bandTop;
      const unplaced = group.filter((node) => node.col === col && node.row === undefined);
      const spread = (unplaced.length - 1) / 2;
      for (const node of unplaced.sort((first, second) => wanted(first) - wanted(second))) {
        row = Math.max(row, Math.round(wanted(node) - spread));
        node.row = row;
        row++;
      }
      bandBottom = Math.max(bandBottom, row);
    }
    bandTop = bandBottom + (group.length > 1 ? 1 : 0);
  }
}

function assignColumns(nodes, byId, blockers) {
  const visiting = new Set();
  const column = (id) => {
    const node = byId.get(id);
    if (node.col !== undefined) return node.col;
    if (visiting.has(id)) throw new Error(`cycle through ${id}`);
    visiting.add(id);
    node.col = Math.max(-1, ...blockers.get(id).map(column)) + 1;
    visiting.delete(id);
    return node.col;
  };
  nodes.forEach((node) => column(node.id));
}

// Groups with relations come first, largest first; issues with no relation at all follow.
function connectedGroups(nodes, neighbours) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const seen = new Set();
  const groups = [];
  for (const start of nodes) {
    if (seen.has(start.id)) continue;
    const group = [];
    const queue = [start.id];
    seen.add(start.id);
    while (queue.length) {
      const id = queue.shift();
      group.push(byId.get(id));
      for (const next of neighbours.get(id)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    groups.push(group);
  }
  return groups.sort((first, second) => second.length - first.length);
}

function page({ title, description, nodes, edges, legend = {} }) {
  const x = (col) => PAD + col * GAP.column;
  const legendTop = PAD;
  const y = (row) => PAD + LEGEND_HEIGHT + row * GAP.row;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const width = x(Math.max(...nodes.map((node) => node.col))) + BOX.width + PAD;
  const height = y(Math.max(...nodes.map((node) => node.row))) + BOX.height + PAD;

  const arrows = edges.map((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    const x1 = x(from.col) + BOX.width;
    const y1 = y(from.row) + BOX.height / 2;
    const x2 = x(to.col) - 7;
    const y2 = y(to.row) + BOX.height / 2;
    const bend = (x2 - x1) / 2;
    const curve = `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
    return `<g class="link" data-from="${escape(edge.from)}" data-to="${escape(edge.to)}"><path class="reach" d="${curve}"/>` +
      `<path class="edge${edge.recorded ? ' recorded' : ''}" d="${curve}" marker-end="url(#arrow)"/></g>`;
  });

  const boxes = nodes.map((node) => {
    const left = x(node.col);
    const top = y(node.row);
    const code = node.code ? `<tspan class="code">${escape(node.code)}</tspan> ` : '';
    const box = `<g class="node ${node.kind}" data-id="${escape(node.id)}"><rect x="${left}" y="${top}" width="${BOX.width}" height="${BOX.height}" rx="6"/>` +
      `<text x="${left + 9}" y="${top + 19}">${code}${escape(fit(node))}</text>` +
      (node.tag ? `<g class="tag"><rect x="${left + 10}" y="${top - 8}" width="${node.tag.length * 6.4 + 10}" height="13" rx="6.5"/><text x="${left + 15}" y="${top + 2}">${escape(node.tag)}</text></g>` : '') +
      `<text class="ref" x="${left + BOX.width - 7}" y="${top + 19}" text-anchor="end">${escape(node.ref ?? '')}</text></g>`;
    return node.url ? `<a href="${escape(node.url)}" target="_blank" rel="noopener">${box}</a>` : box;
  });

  const key = [
    ...KINDS.filter((kind) => nodes.some((node) => node.kind === kind)).map((kind) => ({ swatch: `<g class="node ${kind}"><rect width="18" height="14" rx="3"/></g>`, text: legend[kind] ?? kind })),
    ...(graph.edges.some((edge) => edge.recorded) ? [{ swatch: '<path class="edge recorded" d="M0,7 h40"/>', text: legend.recorded ?? 'Recorded in the tracker', wide: true }] : []),
    ...(graph.edges.some((edge) => !edge.recorded) ? [{ swatch: '<path class="edge" d="M0,7 h40"/>', text: legend.proposed ?? 'Proposed', wide: true }] : []),
  ];
  let cursor = PAD;
  const legendMarks = key.map(({ swatch, text, wide }) => {
    const mark = `<g transform="translate(${cursor},${legendTop})">${swatch}<text class="legend" x="${wide ? 48 : 26}" y="11">${escape(text)}</text></g>`;
    cursor += (wide ? 48 : 26) + text.length * 6.6 + 28;
    return mark;
  });

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="claude:search" content="${escape(description)}">
<style>
:root{--bg:#ffffff;--fg:#111418;--muted:#3d444d;--line:#2f353d;--ready:#d6e6fb;--ready-edge:#0b4f9e;--parked-edge:#3d444d;--outside:#ffd9b0;--outside-edge:#a34700;--recorded:#111418}
@media (prefers-color-scheme:dark){:root{--bg:#0f1114;--fg:#f4f5f7;--muted:#c3c8cf;--line:#c3c8cf;--ready:#123a6b;--ready-edge:#8cc0ff;--parked-edge:#c3c8cf;--outside:#6b3300;--outside-edge:#ffb060;--recorded:#f4f5f7}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
main{padding:20px 24px}h1{font-size:17px;font-weight:600;margin:0 0 12px}
.scroll{overflow-x:auto}svg{min-width:${Math.min(width, 1100)}px;width:100%;height:auto;display:block}
a{cursor:pointer}a:hover rect,a:focus rect{stroke-width:3}.node rect{stroke-width:1.6}.node.ready rect{fill:var(--ready);stroke:var(--ready-edge)}.node.parked rect{fill:var(--bg);stroke:var(--parked-edge);stroke-dasharray:5 3}.node.outside rect{fill:var(--outside);stroke:var(--outside-edge);stroke-width:3}
.node text{font-size:12px;fill:var(--fg)}.node .code{font-weight:700}.node .ref{font-size:10.5px;fill:var(--muted)}.legend{font-size:12px;fill:var(--fg)}
.edge{fill:none;stroke:var(--line);stroke-width:1.3;stroke-dasharray:6 4}.edge.recorded{stroke:var(--recorded);stroke-width:1.9;stroke-dasharray:none}
#arrow path{fill:var(--line)}
.node .tag rect,.node.parked .tag rect,.node.ready .tag rect{fill:var(--fg);stroke:none;stroke-dasharray:none}.node .tag text{font-size:8.5px;font-weight:700;letter-spacing:.04em;fill:var(--bg);text-transform:uppercase}
.updated{margin:0 0 8px;font-size:12.5px;color:var(--muted, inherit)}
.reach{fill:none;stroke:transparent;stroke-width:14;pointer-events:stroke}
.tracing .node[data-id],.tracing .link{opacity:.16}.tracing .node.on,.tracing .link.on{opacity:1}
.link.on .edge{stroke-width:3.2}.node.on rect{stroke-width:3}
@media (prefers-reduced-motion:no-preference){.node[data-id],.link{transition:opacity .12s}}
</style></head><body><main>
<h1>${escape(title)}</h1><p class="updated">Last updated: ${updated()}</p>
<div class="scroll"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(description)}">
<defs><marker id="arrow" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z"/></marker></defs>
${arrows.join('\n')}
${boxes.join('\n')}
${legendMarks.join('\n')}
</svg></div>
</main>
<script>${tracing()}</script>
</body></html>
`;
}

// A long label would run into the reference at the right of the box.
function fit({ code = '', label }) {
  const room = LABEL_ROOM - code.length;
  return label.length > room ? label.slice(0, room - 1).trimEnd() + '…' : label;
}

// Hovering or focusing a box lights everything it waits on and everything that waits on it.
// Hovering a line lights the path that runs through that line.
function tracing() {
  return `
const svg = document.querySelector('svg');
const links = [...svg.querySelectorAll('.link')];
const boxes = new Map([...svg.querySelectorAll('.node[data-id]')].map((box) => [box.dataset.id, box]));
const walk = (start, from, to) => {
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length) {
    const id = queue.pop();
    for (const link of links) {
      if (link.dataset[from] === id && !seen.has(link.dataset[to])) {
        seen.add(link.dataset[to]);
        queue.push(link.dataset[to]);
      }
    }
  }
  return seen;
};
const light = (upstreamOf, downstreamOf) => {
  const before = walk(upstreamOf, 'to', 'from');
  const after = walk(downstreamOf, 'from', 'to');
  svg.classList.add('tracing');
  for (const [id, box] of boxes) box.classList.toggle('on', before.has(id) || after.has(id));
  for (const link of links) {
    const { from, to } = link.dataset;
    link.classList.toggle('on', (before.has(from) && before.has(to)) || (after.has(from) && after.has(to)) || (before.has(from) && after.has(to)));
  }
};
const clear = () => {
  svg.classList.remove('tracing');
  svg.querySelectorAll('.on').forEach((lit) => lit.classList.remove('on'));
};
for (const [id, box] of boxes) {
  const target = box.closest('a') ?? box;
  for (const start of ['mouseenter', 'focus']) target.addEventListener(start, () => light([id], [id]));
  for (const end of ['mouseleave', 'blur']) target.addEventListener(end, clear);
}
for (const link of links) {
  link.addEventListener('mouseenter', () => light([link.dataset.from], [link.dataset.to]));
  link.addEventListener('mouseleave', clear);
}
`;
}

function updated() {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date());
}

function escape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}
