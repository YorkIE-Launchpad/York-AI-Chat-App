# LaunchPad MCP pitfalls

## Required fields (common failures)

| Tool                                           | Must send                                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `create_release`                               | `projectId`, `name`, **`startDate`**, **`releaseDate`**                                      |
| `activate_release`                             | `projectId`, `releaseId`, **`reason`**                                                       |
| `update_release_status`                        | `releaseId`, `status`, **`reason`**                                                          |
| `update_release`                               | include **`reason`** with field changes                                                      |
| `seed_release_from_prior`                      | `projectId`, `releaseId`, **`mode`** (`baseline_copy` \| `agent`); `promptText` when `agent` |
| `start_first_revision_from_prompt`             | `projectId`, `releaseId`, **`promptText`** (empty active, no prior tag)                      |
| `get_scope_schema_alignment_report`            | `releaseId`, **`runId`**                                                                     |
| `update_preview_manifest`                      | Only changed fields; `null` clears; no shell operators in commands                           |
| `set_sentry_integration`                       | `sentryProjectSlugs` = **full** list (1–20); omitted slugs are unlinked                      |
| `create_project_cicd` / `attach_project_cicd`  | **`provider`** (GitHub Actions or AWS CodePipeline)                                          |
| `sync_project_cicd_secrets`                    | **`environmentId`** (deploy-map env)                                                         |
| `run_security_review`                          | **`repoFullName`**, **`prNumber`**                                                           |
| `start_visual_fix_with_ai`                     | `runId`, **`repoPath`**, **`sourceBranch`**                                                  |
| `fix_qa_failed_tests`                          | `messageId`, `confirm: true`                                                                 |
| `start_qa_test_import`                         | `s3Key` (ZIP already uploaded — upload not in MCP), `confirm: true`                          |
| `steer_client_link_queued_message`             | `slug`, `releaseId`, `messageId`, **`clientEmail`**                                          |
| `set_release_scope`                            | `items` array (max 500)                                                                      |
| `create_job`                                   | `name`, `automationType`, `targets`, `scheduleType`, `scheduleTime`, `timezone`              |
| `create_cursor_agent`                          | `projectId`, `releaseId`, `promptText`, and `sourceRepository` **or** `sourcePrUrl`          |
| `cursor_agent_followup`                        | `promptText`                                                                                 |
| `start_scratch_agent`                          | `prompt`                                                                                     |
| `init_onboarding`                              | `method` (`zip`\|`scratch`\|`figma`\|`migrate`\|`feedback`); feedback also needs Jira fields |
| `start_onboarding_migrate`                     | `releaseId`                                                                                  |
| `enhance_prompt`                               | `prompt`                                                                                     |
| Backend / infra / cloud-debug `*_send_message` | **`prompt`** (not `message`)                                                                 |
| `update_prd`                                   | `document` object                                                                            |
| `update_budget`                                | `budgetUsd` > 0                                                                              |
| `switch_version`                               | top-level `versionId`                                                                        |
| `install_feedback_snippet`                     | `enabled` boolean                                                                            |
| `start_feedback_ai_fix_batch`                  | `feedbackIds` — **string UUIDs**, min 2                                                      |
| `create_feedback`                              | `projectId`, **`description`** (new UUID every call)                                         |
| `qa_chat_send_message`                         | `chatId`, **`prompt`**; `createTests` needs env + persona                                    |
| `qa_chat_run_tests`                            | `chatId`, **`messageId`** (assistant turn that created specs)                                |
| `qa_browser_set_selection`                     | `chatId`, `environmentId`, `personaId`, **`confirm: true`**                                  |
| `lock_release`                                 | `confirm: true`                                                                              |
| PAT tools                                      | named token fields                                                                           |

## Continuous agent anti-patterns

| Mistake                                                                                                     | Correct                                                                                            |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| End tick with “started implement; wait”                                                                     | Poll in-tick **or** emit `RESUME:` + poll next tick first                                          |
| Bash `sleep` / long shell wait / “poll again in ~5 min”                                                     | MCP status poll every **5–15s** (backoff ~30s); or park with `RESUME:`                             |
| Stop after `Error: aborted` / `Request timed out` and ask user to type `continue`                           | Self-continue: re-poll same tool 2–3× same turn; else `RESUME:` — abort ≠ job failed               |
| Restart Discover every 2m goal tick                                                                         | Resume from active release / `RESUME:` / incomplete phase                                          |
| Mark `GOAL_STATUS: complete` after one lock mid multi-release goal                                          | Complete only when full goal criteria evidenced                                                    |
| Stop after preview/AI fix without Validate + Ship                                                           | Complete SDLC: Validate + Ship; Deploy only if envs                                                |
| Skip Validate always                                                                                        | Default Validate (website `qa_chat_*`) before Ship                                                 |
| Never go back after QA fails                                                                                | Rewind to Build; re-Validate                                                                       |
| `update_feedback` on old UUID for a **new** GrowthOS fix ask                                                | `create_feedback` → new UUID → `start_feedback_ai_fix`                                             |
| Keep re-running AI fix on the same ticket for unrelated bugs                                                | New ask = new feedback row                                                                         |
| Use Mac `send_qa_chat_message` when user wants website QA Chat                                              | Prefer `qa_chat_*` / `qa_browser_*` ([qa-chat.md](qa-chat.md))                                     |
| Implement on locked release                                                                                 | Work only on **new active**                                                                        |
| Seed `mode: agent` without intent                                                                           | Default `baseline_copy`                                                                            |
| Park without durable ids                                                                                    | Always `RESUME: projectId=… releaseId=… step=… next=…`                                             |
| Busy-loop 100ms polls                                                                                       | 5–15s intervals; backoff to ~30s for long jobs                                                     |
| Infinite retry same failed call                                                                             | Max **2** auto-retries; then residual or different tactic                                          |
| Invent product facts in stories                                                                             | Drop back to Discover sensors                                                                      |
| Implement a partial screen, a button with no destination, or a story that contradicts a neighboring feature | Stay in Plan until the journey gate passes (brief + steps with screen, action, result, next)       |
| Large implement/scope batch before the journey is closed                                                    | Close the journey; one AskUserQuestion only for unresolved forks; then the smallest closed journey |
| Expand into the next journey before the closed journey is verified                                          | Finish one closed journey first; adjacent journeys after verify                                    |
| Feature-shaped implement from a one-line title                                                              | `add_discovery_note` plus story acceptance that carry the full journey                             |
| Code/rewrite while blocked on secrets or admin actions                                                      | Ask once → park `RESUME:` → resume when unblocked                                                  |
| Re-paste the same blocker checklist every `continue`                                                        | One line + re-check only the claimed unblock                                                       |
| Treat list/summarize asks as full SDLC auto-run                                                             | Read-only until user asks to implement/fix                                                         |
| Ignore “just deploy / do it / ship” and invent more prerequisites                                           | User override wins after one-line risk note                                                        |
| Spend without budget check on large agents                                                                  | Optional `get_budget` / cost tools when available                                                  |
| Choose `development` for “fix preview UI”                                                                   | `platform` implement                                                                               |
| Retry `seed_release_from_prior` on a project with no tagged revision                                        | `start_first_revision_from_prompt` or `create_empty_react_revision`                                |
| Call `infra_analysis_chat_*`                                                                                | Real prefix is **`infra_chat_*`**                                                                  |
| Treat `get_*_connect_url` as “connected”                                                                    | It returns a URL the human must open; re-check `get_integrations_status`                           |
| `create_preview_direct_link` on EC2/docker-compose                                                          | ECS only (409); use `share_client_link_preview` + `get_client_link`                                |
| `create_project_cicd` without asking                                                                        | Creates real infrastructure — user confirm first                                                   |
| Ask “should I deploy?” when project has no environments                                                     | `get_deploy_map` empty → `DEPLOY: n/a`; never ask                                                  |
| Has environments after Ship but never sense deploy                                                          | Run when ready, or ask once; set `DEPLOY: done` / `asked` / `skipped`                              |
| Development implement without schema context                                                                | `get_project_schema_inventory` first; check alignment report after                                 |

## Model router (Cursor agents)

- LaunchPad **always** chooses Cursor `--model` via model router.
- Do **not** pass `model` on `create_cursor_agent`.
- Admins: platform/project model router tools; modes `fixed` / `self_select` / `fixed_by_part`.

## IDs

- **Feedback** ids are **UUIDs**. Integers fail validation.
- **Release** / **project** ids are positive integers.
- Never invent ids — resolve via list/get.

## Confirm gates

Pass `confirm: true` for destructive tools, including:

`lock_release`, `delete_project`, `delete_feedback`, `cancel_*`, `revert_release_to_baseline`, `disconnect_*`, delete jobs, `fail_stuck_dev_repo_git_ops`, `redetect_preview_manifest`, `delete_preview_screen`, `delete_sentry_integration`, `disable_project_cicd`, `spawn_deploy_regression_fix_agent`, `fix_qa_failed_tests`, `start_qa_test_import` / `stop_qa_test_import`, `stop_agent_analytics_run`, `delete_managed_prompt`, etc.

## Polling (no SSE)

Cadence: **5–15s** (backoff ~30s for long jobs). Never bash `sleep` / “wait N minutes.” Abort/timeout → re-poll same tool 2–3× (self-continue), else `RESUME:`.

| Start                                                                    | Poll                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `lock_release`                                                           | Platform: `get_release_lock_status` (short cadence while running). Dev implement: `skipLockAgentOperations: true` |
| `start_scope_implement`                                                  | `get_scope_implement_*` + `list_versions` until terminal (or `RESUME:` park)                                      |
| `start_feedback_ai_fix`                                                  | `get_feedback_ai_fix_status`                                                                                      |
| `spawn_dev_agent` / `create_cursor_agent`                                | `get_agent_status` / `get_cursor_agent`                                                                           |
| `*_chat_send_message`                                                    | matching `*_get_session`                                                                                          |
| `start_backend_cloud_deploy`                                             | deploy latest/run                                                                                                 |
| `start_preview`                                                          | `get_preview_status` → then `get_preview_snapshot`                                                                |
| `run_infra_analysis`                                                     | infra latest/result                                                                                               |
| `generate_understand_graph`                                              | `get_understand_status`                                                                                           |
| QA generation (Mac)                                                      | `get_qa_message` / `retry_qa_generation`                                                                          |
| `qa_chat_send_message`                                                   | `qa_chat_get` / `qa_chat_agent_status`                                                                            |
| `qa_chat_run_tests`                                                      | `qa_chat_test_run_status` until `done`                                                                            |
| `generate_qa_tests` / `run_qa_tests`                                     | `get_qa_generation_status` / `get_qa_test_run_status`                                                             |
| `migrate_frontend`                                                       | `get_cursor_agent` (pipeline / `MIGRATE_PLATFORM_SYNC_FAILED` = terminal). Tool preflights GitHub readiness       |
| `start_first_revision_from_prompt` / `spawn_deploy_regression_fix_agent` | `get_cursor_agent`                                                                                                |
| `run_client_link_verify`                                                 | `get_client_link_verify_status` (`idle\|running\|passed\|failed\|skipped`)                                        |
| `create_project_cicd` / `enable_project_cicd`                            | `get_project_cicd`                                                                                                |
| `run_project_cicd`                                                       | `get_backend_cloud_deploy_run` (`runId`)                                                                          |
| `start_visual_fix_with_ai`                                               | `get_visual_run_fix_status`                                                                                       |
| `start_qa_test_import`                                                   | `get_qa_import_job_status` (`jobId`)                                                                              |
| `start_qa_tests_export` / `start_qa_export_pr`                           | `get_qa_tests_export_status` / `get_qa_export_pr_status`                                                          |

Stop on terminal statuses (`completed`, `failed`, `cancelled`, `ERROR`, locked&&!agentActive, `MIGRATE_PLATFORM_SYNC_FAILED`, etc.).

## Build Frontend App (migrate) mistakes

| Mistake                                                   | Correct                                                 |
| --------------------------------------------------------- | ------------------------------------------------------- |
| Call `migrate_frontend` then wait for UI confirm          | Server does not wait; poll `get_cursor_agent`           |
| Ignore GitHub readiness / invite errors                   | Fix Integrations or accept launchpad invite; then retry |
| Treat `MIGRATE_PLATFORM_SYNC_FAILED` as still running     | Terminal failure — read detail; residual or retry once  |
| Use `start_migrate_frontend_agent` for Build Frontend App | Use **`migrate_frontend` only**                         |

## Goal-tick / long-job anti-patterns

| Mistake                                             | Correct                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Exit right after migrate/implement “started”        | Poll to terminal; then next step                                                                      |
| Wait for next /goal interval instead of polling     | Interval is backstop; in-tick poll                                                                    |
| Bash `sleep` / “I’ll check in N minutes”            | Short MCP poll cadence or durable `RESUME:` — never sleep theater                                     |
| Stop on abort/timeout and wait for user `continue`  | Self-continue re-poll 2–3×; else `RESUME:` + poll first next tick                                     |
| Treat “Agent not found” as terminal                 | Alternate: versions / implement / preview                                                             |
| Park mid-job without RESUME                         | Always durable RESUME line                                                                            |
| Restart seed/journey every tick                     | Resume prior release/revision                                                                         |
| Claim ≥95% parity without screenshots               | Side-by-side or residual + reason                                                                     |
| Report a UI change with no image                    | `get_preview_snapshot` per changed route; images in the reply (or `SNAPSHOT: unavailable (<reason>)`) |
| `fullPage: true` by default                         | Viewport snapshot first; full page only when the change is below the fold                             |
| Snapshot while preview is `STARTING`                | Poll `get_preview_status` until ready (409 `PREVIEW_NOT_RUNNING` → `start_preview`)                   |
| Snapshot after backend-only / infra / planning work | `SNAPSHOT: skipped (no UI change)`                                                                    |
| Stop at preview “loading Login”                     | Mock creds / restart_preview / evidence                                                               |
| Backend Code for preview parity                     | Platform implement only unless asked                                                                  |

## Release / revision mistakes

| Mistake                                          | Correct                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| Activate without `reason`                        | Always pass reason                                                        |
| Implement on locked release                      | New active only                                                           |
| Preview with zero revisions                      | Seed baseline_copy first                                                  |
| Seed without `mode`                              | Always pass mode                                                          |
| Skip lock poll                                   | Platform short-cadence poll (or `RESUME:`)                                |
| Default development target                       | Default **platform**                                                      |
| Lock after development implement with agent      | `skipLockAgentOperations: true`                                           |
| Stop implement poll early / sleep between checks | Keep short-cadence MCP polls; park with `RESUME:` only if poll budget hit |
| Second concurrent active                         | Prefer lock first                                                         |
| `switch_version` expecting live                  | Use `activate_version`                                                    |
| Confuse release `1.0.0` with revision            | Revisions are R1, R2, …                                                   |

## Backend Code chat mistakes

| Mistake                                 | Correct                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Send with `message`                     | Use **`prompt`**                                                                                     |
| Fall back to `spawn_dev_agent`          | Stay on backend*code_chat*\*                                                                         |
| Use `agent_followup` with chat agent id | Keep send_message                                                                                    |
| Assume archive blocks sends             | send get-or-creates session                                                                          |
| Resend while a turn is running          | `*_list_queue` / `*_steer_queued_message`, or `backend_code_chat_stop` / `infra_chat_stop` then send |
| Leave infra IaC proposals pending       | `infra_chat_confirm_change` / `infra_chat_reject_change`                                             |

## Project memory

| Mistake                                     | Correct                                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Manually curating memory each turn          | Self-updates; `refresh_project_memory` only to force                                         |
| Expect memory always                        | Gated by `PROJECT_MEMORY_ENABLED`                                                            |
| Expect one sighting to stick                | Preferences need ≥2 sightings                                                                |
| Re-call `refresh_project_memory` while busy | Poll `get_project_memory` → `knowledgeRefresh.status` until idle/failed                      |
| Expect knowledge without a development repo | Link a development repo; use `update_project_memory_settings` only when `hasDevelopmentRepo` |
| Ignore `knowledgeRefresh.lastCostUsd`       | Cost materializes after the Cursor agent finishes (usage ledger)                             |

## Hard exclusions (no MCP tools)

- AWS cloud-debug MCP (`aws_command`, `get_deploy_context`)
- Webhooks, OAuth callbacks, plugin key poll/complete
- Multipart ZIP/file uploads and S3 presign uploads (use UI for ZIP revisions / QA test ZIPs)
- SSE (`*/stream`, `*/agent-events`)
- Internal deploy secret routes
- Public stakeholder-email-only chat mutations

## Auth

- Prefer MCP API key (`lp_mcp_…`) or JWT Bearer
- Create keys: Integrations → LaunchPad MCP, or `create_mcp_api_key`
- 401/403 → stop; refresh token / new key
