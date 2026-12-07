# York OS connectors — tools & join keys

Use this when planning multi-source calls. Model-facing MCP names are typically
`mcp__{Server}__{tool}` (spaces → `_`). First-party meeting tools have no MCP
prefix. In meta mode, discover with narrow `mcp_search_tools` then
`mcp_call_tool`.

Zoom OAuth is **capture only** — no Zoom MCP. Notes live in `meeting_*`.

## Hub (York IE HUB)

Load `hub-mcp` for deep workflows. Identity key is usually **email**.

| Tools (primary)                                                                             | Join keys out                 | Typical next                              |
| ------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------- |
| `list_employees`, `search_organization`, `get_employee_profile`                             | email, name, squad/team       | Calendar attendees; Slack; Gmail; leave   |
| `get_leave_wfh_calendar`                                                                    | leave/WFH by people           | Meeting prep / staffing notes             |
| `list_clients`, `get_client`                                                                | **clientId**, client name     | projects, quotations, comms by name       |
| `list_quotations`, `get_quotation`, `list_quotation_items`, `get_quotation_linked_projects` | quotation id, **project ids** | Hub projects; Launchpad; Jira             |
| `list_projects`, `list_project_summaries`, `get_project`                                    | **projectId**, title, client  | allocations; Launchpad; Jira; Slack/Gmail |
| `list_project_allocations`, `get_project_allocation_timeline`                               | staff **emails**              | leave; Slack; Calendar                    |
| `list_project_release_notes`                                                                | release-note text             | status briefs                             |
| `generate_timesheet_summary` / timesheet tools                                              | summary text                  | Calendar event description                |
| Analytics `get_*_analytics`                                                                 | metrics                       | leadership / status when asked            |

## R&D Launchpad

Load `rnd-launchpad-mcp-sdlc` for release loop / Build / Validate.
**Code edits & deploy:** never patch product source or deploy from the GrowthOS
workspace — only via LaunchPad MCP (implement / feedback AI fix / migrate /
`get_deploy_map` → deploy/CI). Never deploy via AWS/CLI/kubectl/Vercel/Bash.
**Implement asks:** close the journey gate in `rnd-launchpad-mcp-sdlc` before a new feature or flow change (entry through outcome, joined to neighboring features). AskUserQuestion only for forks that journey cannot resolve — do not assume. Narrow bugfixes stay narrow.

| Tools (primary)                                                            | Join keys out           | Typical next                |
| -------------------------------------------------------------------------- | ----------------------- | --------------------------- |
| `get_me`, `list_projects`, `list_project_names`, `get_project`             | Launchpad **projectId** | releases; Hub match by name |
| `list_releases`, `get_release`, `get_release_lock_status`, `list_versions` | release / revision ids  | scope, QA, lock wait        |
| Discover/Plan/Build/Validate tools                                         | epic/story/feedback ids | status when delivery asked  |
| `search_project_rag`, `ask_project_assistant`, `get_project_memory`        | distilled facts         | enrich status narrative     |

## GTM Launchpad

Load `gtm-launchpad-mcp` for client workflows, pieces, content calendar, brand
profile, users, skill library, and audit logs. MCP namespace is
`Gtm-Launchpad` (not the product-platform `Launchpad` server used by R&D).

| Tools (primary)                                                             | Join keys out                            | Typical next                                 |
| --------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| `list_accessible_clients`, `resolve_workspace`                              | **clientId**, **projectId**              | pass on every later workspace call           |
| `list_workflows`, `describe_workflow`, `list_flow_steps`, `get_step_config` | **flowId**, stepName                     | configure / update / enable                  |
| `get_piece_schema`, `get_piece_property_options`, `list_connections`        | piece schema, `authConnectionExternalId` | `configure_*` / `create_step`                |
| `set_workflow_status`, `run_workflow`, `get_last_run`                       | run status                               | confirm enable only when status is `ENABLED` |
| Calendar / brand / prompts / users / audit tools                            | workspace ids                            | see skill `references/tools-catalog.md`      |

Protocol: mutations preview first, then retry with `confirm: true`. Discover
live tools via `GetDynamicTools` — RBAC may hide some.

## Orbit (York IE Orbit / throughline)

Load `orbit` **only when the Orbit MCP connector is connected**. Product brand is
Orbit; npm name is throughline. This is not the Matter radar orbit.

Initiatives are the source of truth. Hub links supply allocation and headcount
only — monthly cost is Leadership-entered and never comes from Hub. Generated
decks are frozen snapshots; re-run creates a new deck.

The connected server is name **Orbit**, HTTP (Streamable),
`https://orbit.yorkdevs.link/mcp`, with writes only when Allow writes is on.
Tools are `mcp__Orbit__*` (16 on the live server). Catalog:
`orbit` skill `references/tools.md`. If the connector is disconnected, skip it
and say so.

## R&D Pulse / GTM Pulse

No fixed inventory in-repo. After client/project identity is known, use
`mcp_search_tools` on the Pulse server for metrics/health tools. Do not invent
tool names.

## Slack

| Tools                                    | Join keys out                    | Typical next                                                                                |
| ---------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| `search_messages`, `get_channel_history` | channel, `thread_ts`, permalink  | `get_thread`; Sources                                                                       |
| `get_thread`                             | full thread text                 | synthesize                                                                                  |
| `get_user`                               | Slack profile / email if present | Hub cross-check                                                                             |
| `post_message`                           | (write — ask)                    | only when user wants a send; **never** `#general` or `#virtual-water-cooler` (hard-blocked) |

## Gmail

| Tools                                                                 | Join keys out                        | Typical next                                        |
| --------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------- |
| `search_emails`                                                       | message id, subject, links           | `get_email`                                         |
| `get_email`                                                           | body, attachment ids, Drive/doc URLs | `download_attachment`; Drive `get_document_content` |
| `download_attachment`                                                 | saved file path in Downloads         | open the path; read `text_excerpt` when present     |
| `list_labels`                                                         | label id + name                      | `modify_email_labels`                               |
| `send_email` / drafts / `send_draft` / labels / trash (optional HTML) | (write — ask)                        | only when user wants send/draft                     |

## Google Drive

| Tools                                                                                                           | Join keys out                | Typical next        |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------- |
| `search_files`, `list_files`, `get_file_metadata`                                                               | **file_id**, `web_view_link` | content tools       |
| `get_document_content`                                                                                          | doc text / sheet CSV         | synthesize          |
| `get_spreadsheet_values`                                                                                        | cell `values` (2D)           | synthesize / update |
| create/update/append doc, create/update/append/clear sheet, add sheet, folder, upload, share, rename/move/trash | (write — ask)                | only when user asks |

Prefer `create_spreadsheet` / `update_spreadsheet_values` / `append_spreadsheet_values` when the user wants a **Google Sheet**. Use the local xlsx skill only for a local `.xlsx` file. Drive mutations use `drive.file` and may fail (403) on files the app did not create or open.

## Google Calendar

| Tools                                                                 | Join keys out                                       | Typical next                      |
| --------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------- |
| `list_calendars`                                                      | **calendar_id**, summary, primary                   | event tools with `calendar_id`    |
| `list_events`, `search_events`                                        | event ids, titles, times                            | `get_event`                       |
| `get_event`                                                           | attendee **emails**, description links, `html_link` | Hub; Slack/Gmail; Drive; meetings |
| `query_freebusy`                                                      | busy intervals                                      | `create_event` scheduling         |
| `create_event` (optional Meet) / update / delete / `respond_to_event` | (write — ask)                                       | Hub-resolved emails first         |

Pass `calendar_id` on event tools when not using the primary calendar (from `list_calendars`).

## Matter (first-party)

Current radar and calendar meetings already collected in the app. No MCP prefix.

| Tools                                      | Join keys out                          | Typical next                     |
| ------------------------------------------ | -------------------------------------- | -------------------------------- |
| `matter_list`                              | signal **id**, severity, orbit, source | `matter_read`                    |
| `matter_read`                              | summary, why, raw details, url         | connector follow-up only if thin |
| `matter_meetings` / `matter_meeting`       | meeting **id**, when, prep note        | `matter_prep` when the user asks |
| `matter_prep`, `matter_scan`, `matter_act` | (write — ask)                          | confirm, then re-read            |

## Loops (first-party)

Persistent commitments. Distinct from Matter signals, which re-rank every scan.

| Tools                                    | Join keys out                            | Typical next            |
| ---------------------------------------- | ---------------------------------------- | ----------------------- |
| `loop_list`                              | loop **id**, due, owner, status          | `loop_read`             |
| `loop_read`                              | notes, research note, matter/meeting ids | deepen via those ids    |
| `loop_research`                          | cited research note                      | answer from the note    |
| `loop_create`, `loop_close`, `loop_drop` | (write — ask)                            | only when the user asks |

## Meetings (first-party)

| Tools            | Join keys out                                      | Typical next                        |
| ---------------- | -------------------------------------------------- | ----------------------------------- |
| `meeting_search` | meeting **id**, title, date, summary               | `meeting_read`                      |
| `meeting_read`   | summary, action items, topics, optional transcript | synthesize; Sources as Meeting + id |

## Jira / Confluence (Atlassian)

| Tools                                              | Join keys out   | Typical next            |
| -------------------------------------------------- | --------------- | ----------------------- |
| `searchJiraIssuesUsingJql`, `getJiraIssue`, …      | issue key, URLs | status / agenda context |
| `searchConfluenceUsingCql`, `getConfluencePage`, … | page id, URLs   | docs context            |
| shared `searchAtlassian` / `fetchAtlassian`        | resource refs   | deepen                  |

## Breadth checklist (status / prep)

When the ask is status, brief, prep, or “what’s going on with X”, plan to touch
every **connected** system that can hold signal:

`[ ] Hub  [ ] Launchpad (if delivery)  [ ] Orbit (if the initiative connector is connected)  [ ] Slack  [ ] Gmail  [ ] Meetings`
`[ ] Drive  [ ] Calendar  [ ] Jira  [ ] Confluence  [ ] Pulse (if metrics)`
`[ ] Matter (radar)  [ ] Loops (commitments)`

Mark skipped (disconnected/error) in the reply. Never pretend you searched a
skipped connector.
