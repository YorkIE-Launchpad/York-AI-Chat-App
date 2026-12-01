# Orbit domain

Load this before creating or editing an initiative, deciding resourcing or marketing collateral, or generating a review deck. Live MCP schemas win when they disagree with this file.

## Initiative fields

- Basics: name, function, owner, objective, priority (Critical → Low), stage, status, start/dates
- Milestones: target date, complete flag, actual date. Overdue = incomplete and past due
- Resourcing needs: type + description. Decision path: pending → approve / partial / reject (revise is allowed)
- Hub: optional linked Hub projects for allocation and headcount only
- Impact: function metrics, strategic pillars, marketing collateral status
- Updates: weekly status (non–On Track needs a reason) and a discussion thread for exec questions

Draft initiatives are not in roll-ups until they leave draft.

## Stages

idea → concept validation → planning → execution → pilot → enablement → change management → evaluation → maintenance → closed

The portfolio default list hides Closed. Include Closed only when the user asks for finished work.

## Status

on track / at risk / on hold / blocked, plus archived and deleted.

Problems should stay visible: at risk and blocked matter more than on track in any summary.

## Strategic pillars

Catalog tags Initiative Leads can attach: Delivery, Automation, Quality, Governance & Insight, Learning & Development, Business Value Creation. Admins maintain the catalog. Do not invent pillars outside what the live catalog returns.

## Resourcing and cost

- Function Head and Function Lead can approve resourcing for their function. They have parity.
- Cost & Resourcing is Leadership only. Do not offer cost rollups to Admins.
- Linking a Hub project syncs people, role/function, allocation %, and headcount. It never changes monthly cost.
- If Hub sign-in is not configured, say so. Manual resourcing and monthly cost stay as entered.

## Marketing collateral

Leadership marks collateral Considered, Published, or Ruled Out. Only the initiative lead, or that function’s Head/Lead, updates fields the product restricts to them. If a tool returns a permission error, report it.

## Gap analysis

Initiative × function matrix. A cell can stay as the current call, be marked an idea (held for vetting), or be recorded as not required. Cross-functional vetting happens before an idea becomes active work. Only Leadership, Admins, or that function’s head can decide a cell when the product says so.

## Review decks

`generate_review_deck` takes `monthYear` (`YYYY-MM`) only and returns the deck record plus a download path. Do not pass a function argument; the connected tool does not have one. The deck itself still covers the portfolio (per function inside the slides).

Typical slides: cover → What Changed (delta vs the earlier deck in that scope) → master summary → per function (title, initiative table with Since Last Deck, Gantt with a today line, Needs Attention for overdue or pending).

The first deck in a scope has no What Changed slide; it is the baseline.

Present fullscreen; re-run creates a new deck from live data. Download is a `.pptx` (PDF export is separate). Nothing is generated until the user asks to generate.

If the reporting month is missing, or the template has no slides for the functions in scope, say that and do not invent slides.

## Admin

Users (onboard, edit, deactivate — deactivated users keep records and cannot sign in), business functions and their heads, review cadence (decks are per month, on demand), strategic pillars, master deck template, branding on cover/section/footer, audit log (every change recorded under the role held at the time).

## Preview vs production

The product SPA can run on demo data. Production persistence is the shared DynamoDB table `project-tracker-production`, with Cognito / Google Workspace auth and Hub machine-to-machine for projects and allocations. When MCP is connected, treat tool results as the source of truth either way. Do not assume the in-memory preview store is what the user is looking at unless a tool result says so.
