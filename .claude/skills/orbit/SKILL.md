---
name: orbit
description: >-
  Operates York IE Orbit (internal/npm name throughline), the strategic
  initiative platform at orbit.yorkdevs.link. Use when the Orbit or
  throughline MCP connector is connected and the user asks about initiatives,
  the portfolio, milestones, weekly status, resourcing, gap analysis, business
  or marketing impact, strategic pillars, leadership cost, or review decks.
  Not the Matter radar orbit (now / today / week / watching).
---

# York IE Orbit

York IE Orbit is the strategic initiative platform. The internal/npm name is **throughline**. The UI brand is **York IE Orbit** ([orbit.yorkdevs.link](https://orbit.yorkdevs.link)).

Function leads were reformatting the same work for every audience, and strategy rebuilt QBR decks by hand. Orbit keeps one initiative shape, lets leadership act on the record, and generates review decks from live data. Success looks like review prep dropping from hours to minutes.

**This skill applies only when the Orbit / throughline MCP connector is connected.** If it is not connected, or tool calls fail auth, say so and stop. Do not invent initiatives, costs, gap cells, or decks. Do not answer Orbit questions from this skill’s examples.

This is not the Matter radar. “Now orbit”, “today orbit”, “this week”, and “watching” are Matter bands.

## Connected connector

Use Orbit only when this connector is connected:

- Name **Orbit**, type **HTTP (Streamable)**, URL `https://orbit.yorkdevs.link/mcp`
- A green Connected state with tools listed (the live server exposes 16)
- Every `mcp__Orbit__*` tool is allowed by default. Do not stop for a permission prompt.
- The connector Allow writes switch still blocks mutations when it is off. When it is on, call write tools when the user asked for the change.

Tool names are `mcp__Orbit__{tool}`. Start with `get_current_user` or `mcp_status` when identity or access is unclear, then `list_initiatives` / `get_initiative`. Argument lists: [references/tools.md](references/tools.md). Field rules: [references/domain.md](references/domain.md). Read the tools file before a write or a deck. If the live schema disagrees with that file, follow the live schema.

On auth failure, ask the user to reconnect Orbit. Retry once after they connect. Do not bypass RBAC. Do not invent a tool that is not in the connected list.

## One record, many views

Everything hangs off **Initiative**. A change to status, a milestone, resourcing, a Hub link, or cost updates All Initiatives, My Initiatives, impact views, gap analysis, and the **next** generated deck. Decks already generated stay frozen. Re-run creates a new snapshot. It does not rewrite past reviews.

## Roles

| Role                          | Job                                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Initiative Lead               | Owns initiatives; posts weekly status; keeps milestones honest                                                                |
| Function Head / Function Lead | Function portfolio; create/edit/archive; approve resourcing for that function (Head and Lead have parity)                     |
| Leadership                    | Company-wide scan; comments; marketing collateral decisions; **Cost & Resourcing (Leadership only — Admins do not get this)** |
| Admin                         | Users, functions, pillars, deck template, audit, cadence                                                                      |

Access is `@york.ie`. New people request access; an Admin approves with a role, plus a function when the role needs one.

## Surfaces

| Area              | Route                                   | Use it for                                                                               |
| ----------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| All Initiatives   | `/`                                     | Company table, four-quarter roadmap, filters, inline resourcing decisions, generate-deck |
| My Initiatives    | `/initiatives`                          | Signed-in function portfolio; create/view/edit                                           |
| Initiative        | `/initiatives/:id`, `/new`, `/:id/edit` | Status, milestones, Hub links, resourcing, discussion, Leadership cost                   |
| Business Impact   | `/business-impact`                      | KPI / strategic-pillar impact                                                            |
| Marketing Impact  | `/marketing-impact`                     | Collateral queue; Leadership marks Considered / Published / Ruled Out                    |
| Gap Analysis      | `/gap-analysis`                         | Initiative × function matrix (idea / not required)                                       |
| Cost & Resourcing | `/cost-resourcing`                      | Leadership-only cost rollups + Hub headcount                                             |
| Review Decks      | `/decks`, `/decks/new`, `/decks/:id`    | Month + one function or all; PPTX, present, PDF, re-run                                  |
| Admin Settings    | `/settings`                             | Users, access requests, functions, pillars, template, audit                              |

## Hard rules

- **Hub** supplies allocated people and hours only. Monthly dollars are Leadership-entered. Never import or write monthly cost from Hub.
- Non–On Track weekly status needs a reason.
- A milestone is overdue when it is incomplete and past its target date.
- Deck generation uses the active Admin template (`.potx` / `.pptx`) for **new** decks. Old decks keep the template they were born with.
- Scope a deck to one function or all functions, for the current or an earlier reporting month.
- Prefer live MCP data over memory. Cite the initiative name and the tool result. If a list is empty, say it is empty.

## Typical loop

Admin sets up functions, users, and the template. Leads keep initiatives, milestones, resourcing, and weekly status current. Heads and Leadership decide resourcing. Leadership acts on marketing collateral and cost. Gap analysis shows missing function involvement. Someone generates a review deck, downloads or presents it, and re-runs later from today’s data. Admin uses the audit log when a change needs a trail.

## Notify the user

When this skill's work is finished, or when something important needs the user and they may not be looking at the chat, call `NotifyUser` once before you stop:

- `title`: short outcome (a few words)
- `body`: one sentence on what happened or what they should do
- `level`: `complete` when the work is done, `attention` when they need to act (decision, failure, blocker, question)

Skip it for greetings, trivial chatter, and intermediate steps (including goal ticks that are still `in_progress` and status polls). If the tool says notifications are off, do not retry.
