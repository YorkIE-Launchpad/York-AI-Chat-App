# Orbit MCP tools

Connected connector this skill uses:

| Field  | Value                                                                          |
| ------ | ------------------------------------------------------------------------------ |
| Name   | Orbit                                                                          |
| Type   | HTTP (Streamable)                                                              |
| URL    | `https://orbit.yorkdevs.link/mcp`                                              |
| Writes | Only when Allow writes is on, and only when the user asked to change something |

Call the live tools on that server (`mcp__Orbit__…`). Schemas below match the connected catalog (16 tools). If a tool is missing or its arguments differ, follow the live schema.

Required arguments are marked \*.

| Tool                   | Use                                                                                                                   | Arguments                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `mcp_status`           | Server version, auth, how many initiatives this caller can see                                                        | none                                                                                                            |
| `get_current_user`     | Signed-in person from the Cognito access token                                                                        | none                                                                                                            |
| `list_functions`       | Business functions and each one’s active initiative count                                                             | none                                                                                                            |
| `list_initiatives`     | Initiatives visible to the caller                                                                                     | function, stage, status, pillar, search, milestoneDueFrom, milestoneDueTo, page, pageSize                       |
| `get_initiative`       | One initiative: milestones, phases, Hub headcount, comments, weekly status, decks. Cost only for Leadership and Admin | \*id                                                                                                            |
| `get_roadmap`          | Quarterly lanes per function. Band end is target date, else latest milestone due, else start                          | from, to                                                                                                        |
| `create_initiative`    | Same validation as the web form. Priority is required                                                                 | *title, description, *function, pillar, *stage, *priority, startDate, targetDate, leadId                        |
| `update_initiative`    | Editable fields. Stage moves follow the stage lock. `monthlyCost` is Leadership-only                                  | \*id, title, description, function, pillar, stage, status, priority, startDate, targetDate, leadId, monthlyCost |
| `list_milestones`      | Milestones with their initiative                                                                                      | dueFrom, dueTo, function                                                                                        |
| `add_milestone`        | Same date rules as the initiative form                                                                                | *initiativeId, *title, \*due, notes                                                                             |
| `update_milestone`     | One milestone                                                                                                         | \*milestoneId, title, due, notes, done, stage, status                                                           |
| `submit_weekly_status` | Admin, or that function’s Initiative Lead, Function Lead, or Function Head                                            | *initiativeId, *note, \*status                                                                                  |
| `list_comments`        | Threads, replies, leadership flag                                                                                     | \*initiativeId                                                                                                  |
| `add_comment`          | Mentions notify like the web UI. Leadership-only comments are Leadership and Admin                                    | *initiativeId, *body, leadership                                                                                |
| `reply_comment`        | Reply; same notification path as a new comment                                                                        | *parentId, *body                                                                                                |
| `generate_review_deck` | Manual review deck for a month. Returns the deck record and its download path                                         | \*monthYear (`YYYY-MM`)                                                                                         |

Dates are the strings the form accepts. Do not add a function argument to `generate_review_deck`; the live tool only takes `monthYear`. Do not send monthly cost on create, and do not send `monthlyCost` unless the signed-in user is Leadership.
