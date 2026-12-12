---
name: dependency-graph
description: Use when asked to map, draw or garden the dependencies between issues in a tracker project (which issue blocks which), or to show such a graph as a page.
---

# Dependency graph

A dependency graph answers one question: what can start now, and what is each other issue waiting on. It is drawn from the tracker's own blocking relations, with proposed relations kept visibly apart from recorded ones.

## 1. Read the tracker

Read every issue in the project, with its relations and its parent. A title list is not enough, and neither is someone's summary of the board.

- Keep recorded relations and proposed ones in separate lists from the start.
- Note each issue's state and labels, since they decide whether anyone will pick it up.
- A blocker outside the project is still a node. Read it too: its project, state and owner.

On Linear: `list_issues` with the project, then `get_issue` with `includeRelations: true` for each one.

## 2. Find what the recorded graph misses

Check these before proposing anything:

- **Level.** Relations set on a parent do not reach its children. Whatever dispatches work, a person or a factory, picks up leaves and reads only a leaf's own blockers.
- **Blockers nobody will do.** A blocker that sits in a backlog or outside the board's filter blocks forever. Name each one.
- **Unrecorded order.** Work that needs another issue's output (a status page needs a send to exist) depends on it whether or not the tracker says so.
- **Blockers that are someone else's open work.** Read the merge request or issue behind it before treating it as a dependency.

## 3. Propose leaf relations

Propose a relation only where one issue cannot be built or verified without the other. Say what each proposal rests on. One read from titles alone is an inference, and is reported as one.

Write nothing to the tracker until the person agrees to the relations. Adding a relation shows up on both issues, including one owned by someone else.

## 4. Draw it

Write the graph as JSON and run the script:

```sh
node ~/.agents/skills/dependency-graph/scripts/graph.mjs graph.json index.html
```

```json
{
  "title": "Inform dependency graph, draft",
  "description": "Two to four plain sentences saying what the page shows.",
  "legend": { "ready": "On the board", "parked": "Backlog, off the board", "outside": "Outside the project", "recorded": "Set in Linear", "proposed": "Proposed" },
  "nodes": [
    { "id": "412", "code": "D3.1", "label": "Place a call", "ref": "412", "kind": "ready", "url": "https://linear.app/acme/issue/VCM-412" }
  ],
  "edges": [
    { "from": "47", "to": "412", "recorded": true }
  ]
}
```

- `kind` is `ready` (someone can pick it up), `parked` (nobody will, as things stand) or `outside` (not in this project).
- An edge runs from the blocker to the blocked issue. `recorded` marks one that exists in the tracker; the rest draw dashed.
- The script puts each issue one column right of its deepest blocker and refuses a cycle. Give a node `col` and `row` to place it by hand when the automatic rows cross too much.
- Give every node its issue's `url`, so its box opens the issue.
- Draw every live issue in the project, not only the ones with relations. An issue with no blocker sits in the first column with no arrow into it, and that is the answer to "what can start now".
- The page traces paths on hover, with no extra input. Hovering or tabbing to a box lights everything it waits on and everything that waits on it, and dims the rest. Hovering a line lights the path through that line. Tell the person this when you hand over a large graph.
- The page prints "Last updated" with the time the script ran, under the title. Regenerate and republish after every tracker change, so the time stays true.
- A node may carry a `tag`, a short word such as a tracker label, drawn as a small dark pill on the box's top edge. Use it for a second grouping that `kind` does not carry.
- Keep labels to a few words. The issue's short code goes in `code` and its tracker number in `ref`.

Publish `index.html` as an artifact. The page is the graph and its legend, with no explanatory text around it.

## 5. Report

Lead with what the graph shows: how many issues can start today, and which blockers nobody owns. Then list the decisions the graph needs from the person.
