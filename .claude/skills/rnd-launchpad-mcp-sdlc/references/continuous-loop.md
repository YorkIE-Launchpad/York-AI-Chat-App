# Continuous LaunchPad SDLC agent

Design for an agent that **never idle-waits** when tools can advance state:
Discover → Plan → Build → Validate → Ship → (Deploy **only if environments**) →
next release → repeat, with rewinds. Complete SDLC every shippable cycle;
deploy is optional and env-gated.

Use with goal ticks (`goal-runner`) or long single turns. Always re-sense reality
via MCP; prior chat is hints only.

---

## 1. State vector

Compute this every tick **from tools** before acting.

```
projectId
releaseId_active          ← list_releases (status=active)
releaseIds_locked         ← list
revision_latest           ← list_versions (for active)
revision_live             ← isActive / live flag
scope_items               ← get_release_scope
implement_run             ← get_scope_implement_active
preview_status            ← get_preview_status
lock_status               ← get_release_lock_status (if recently locked)
feedback_open             ← list_feedback (open/unfixed; includes SENTRY / VISUAL_TEST sources)
qa_chat                   ← qa_chat_list / qa_chat_get (website QA Chat preferred)
qa_reports_recent         ← list_qa_reports
client_link_build         ← get_client_link_verify_status (optional)
has_environments          ← get_deploy_map has ≥1 environment (else deploy is N/A)
cicd                      ← get_project_cicd (only when has_environments)
deploy_health             ← list_deploy_monitors (only after deploys)
deploy_gate               ← n/a | done | asked | skipped | pending
integrations              ← get_integrations_status / get_cursor_status
memory_hint               ← get_project_memory (optional; poll knowledgeRefresh if busy)
RESUME_*                  ← last durable line from thread
goal_criteria             ← user/automation goal text
```

Emit compact status:

```
PHASE: …
RELEASE: releaseId=42 status=active name=1.0.3
REVISION: R4 live=R4
NEXT_ACTION: start_scope_implement
```

---

## 2. Phase state machine

```
                    ┌──────────────┐
         ┌─────────►│  DISCOVER    │◄──────── re-capture if facts missing
         │          └──────┬───────┘
         │                 │ handoff_ready
         │                 ▼
         │          ┌──────────────┐
         │   ◄──────│    PLAN      │◄──────── expand scope / new epic
         │          └──────┬───────┘
         │                 │ active + scope (or seed next)
         │                 ▼
         │          ┌──────────────┐
  QA fail │   ┌─────│    BUILD     │◄─────── fix bugs / more stories
  feedback│   │     └──────┬───────┘
         │    │            │ build_done_for_goal
         │    │            ▼
         │    │     ┌──────────────┐
         └────┴─────│  VALIDATE    │  qa_chat_* / runner
                    └──────┬───────┘
                           │ green_or_accepted_residual
                           ▼
                    ┌──────────────┐
                    │    SHIP      │  lock + wait + list + seed
                    └──────┬───────┘
                           │
                           │
                           │  only if get_deploy_map has environments
                           ▼
                    ┌──────────────┐
                    │   DEPLOY     │  cloud/CI or ask once; else skip (n/a)
                    └──────┬───────┘
                           │
                           └──► PLAN/BUILD on NEW active (forever)
```

Phases are **soft** for navigation and **hard** for product gates:

| Soft                             | Hard                                                             |
| -------------------------------- | ---------------------------------------------------------------- |
| Progress badges, tour order      | No Client Link chat / implement without **active + ≥1 revision** |
| May jump stages                  | Locked release accepts **no** new revisions                      |
| May skip Discover if facts known | Destructive tools need `confirm: true`                           |

---

## 3. Decision procedure (every tick)

### Step A — Resume first

If thread has `RESUME: … step=poll_* next=TOOL`:

1. Call `TOOL` / related poll tools.
2. If still running → poll budget → either keep polling or re-park with updated `RESUME:`.
3. If terminal success → jump to Step C with that completion.
4. If terminal failure → recovery matrix (§6) → do not re-seed whole journey.

### Step B — Preflight freshness

If no projectId, auth failed, or releases never listed this session → preflight again.

### Step C — Pick NEXT_ACTION

Evaluate in order; take the **first true** rule.

| Prio | Condition                                                | NEXT_ACTION               | Primary tools                                                                                                |
| ---- | -------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 0    | Auth failure                                             | `blocked_auth`            | stop                                                                                                         |
| 1    | RESUME poll unfinished                                   | `poll_job`                | status tools from matrix                                                                                     |
| 2    | Zero projects / wrong project                            | `resolve_project`         | `list_project_names`                                                                                         |
| 3    | Goal needs discovery AND capture/profiles empty          | `discover_intake`         | discovery tools                                                                                              |
| 4    | Feature goal AND no epics/stories covering it            | `plan_backlog`            | backlog + suggestions                                                                                        |
| 5    | No release **active**                                    | `ensure_active_release`   | create/activate (reason)                                                                                     |
| 6    | Active has **0** revisions                               | `seed_baseline`           | `seed_release_from_prior`; no prior tag → `start_first_revision_from_prompt` / `create_empty_react_revision` |
| 7    | Active scope items pending implement                     | `implement_scope`         | `start_scope_implement`                                                                                      |
| 8    | Implement running                                        | `poll_implement`          | implement status                                                                                             |
| 9    | New Rn but preview not ready                             | `start_or_fix_preview`    | preview tools                                                                                                |
| 10   | Goal is visual parity / fidelity residual                | `fidelity_loop`           | migrate / platform implement + screenshots                                                                   |
| 11   | User/GrowthOS asked a **new** fix (not same UUID retry)  | `create_and_fix_feedback` | `create_feedback` → `start_feedback_ai_fix` (never overwrite old ticket)                                     |
| 12   | Open feedback bugs (incl. Sentry / visual) needing fix   | `fix_feedback`            | `start_feedback_ai_fix` / `start_visual_fix_with_ai` on **that** UUID                                        |
| 13   | No recent green QA this cycle                            | `run_qa`                  | website `qa_chat_*` ([qa-chat.md](qa-chat.md)), or Mac runner; `run_client_link_verify`                      |
| 14   | QA failed items open                                     | `qa_to_feedback_or_fix`   | `create_feedback` / move / `fix_qa_failed_tests` / fix                                                       |
| 15   | Backend architecture in goal + code ready                | `backend_or_architecture` | schema inventory + backend chat / understand / infra                                                         |
| 16   | Validate green; not locked this cycle                    | `ship_lock`               | lock + poll                                                                                                  |
| 17   | Just locked / next active empty                          | `seed_next_cycle`         | list + seed                                                                                                  |
| 18   | Seeded/shipped; **has environments**; deploy not settled | `cloud_deploy_or_ask`     | deploy/CI → monitors, or ask once. **No envs → skip this row** (`DEPLOY: n/a`)                               |
| 19   | Idle with remaining goal work                            | `expand_scope_or_plan`    | suggestions / new stories                                                                                    |
| 20   | Goal fully evidenced (DEPLOY n/a or settled if envs)     | `complete`                | GOAL_STATUS complete                                                                                         |

### Step D — Act + poll

Execute NEXT_ACTION with required fields (see pitfalls). After any **start**, poll.

### Step E — Verify + write durable state

Update mental model; write PHASE / NEXT_ACTION / RESUME / SNAPSHOT / GOAL_STATUS.

A UI change counts as **verified only once a snapshot is attached**: preview ready →
`get_preview_snapshot` for each changed route → images in the reply. Otherwise write
`SNAPSHOT: skipped (no UI change)` or `SNAPSHOT: unavailable (<reason>)`.

---

## 4. Phase recipes

### 4.1 Discover — sense and deepen product memory

**Enter when:** greenfield, user said discover, or Plan keeps inventing unknowns.

**Loop:**

1. `get_client_details` / discovery summary if available.
2. Intake: `add_discovery_note`, website `scrape_client_website` / `enrich_client_details`, meetings/granola ingest when connected.
3. `discovery_chat` / `generate_discovery_summary` / `patch_discovery_summary`.
4. Docs/PRD as needed: `generate_prd`, `generate_workspace_document`, `workspace_document_chat`, `sync_prd_from_discovery`.
5. Handoff when: enough context to write epic/stories without fiction **or** goal only required capture notes.

**Do not:** start implement without Plan/release readiness for ship goals.

**Suggested tool chain:**

```
get_client_details → enrich/scrape if empty → add_discovery_note (goal paste)
→ generate_discovery_summary → generate_prd (if missing) → PHASE plan
```

### 4.2 Plan — closed journey + backlog + one active release + scope

**Enter when:** Discover handoff, mid-product feature request, or the journey gate is not closed.

**Sense the existing product before writing stories** (do not invent neighboring behavior):

1. `get_project`, discovery summary / PRD if present, current backlog and release scope.
2. Preview routes when a revision already exists.
3. `get_project_memory` when available (preferences, IA, conventions).

**Journey brief** (required for a new feature or a flow change). Every step has a screen, an action, a result, and a next step:

- Who starts it, and from which existing screen or entry.
- Happy path a person can finish.
- Empty, error, permission, cancel, and success outcomes.
- How it joins neighboring features (navigation, shared data, state that must stay consistent).
- Explicit out-of-scope.

If two steps contradict or a step has no destination, stay in Plan. Fill the gap from product context, or one AskUserQuestion. Do not exit to Build.

**Persist, then scope:**

1. `add_discovery_note` with the brief.
2. `get_backlog_suggestions` → `apply_backlog_suggestion` / create epic+stories. Acceptance text repeats the same steps — not a one-line title.
3. `list_releases` — if none active: `create_release` or `activate_release` + **reason**.
4. Prefer **one** active; leave others draft/locked/skip.
5. `set_release_scope` with stories/items that carry the journey (max 500, structured).
6. Optional: `get_release_feature_suggestions`, `release_suggestion_repo_scan` — reject suggestions that are partial screens or that fight the brief.

**Exit to Build when:** the journey gate has passed, an active release exists, and scope stories together finish that journey (entry through outcome). Seed-only or agent work still needs the journey inside `promptText` when the work is a new feature.

### 4.3 Build — seed → implement → preview → migrate → optional backend/cloud

**Always gate:** journey gate passed for a new feature or flow change; active release + revision (seed if empty). A partial screen is not implementable. Bugfixes of already-specified behavior name the journey step and must not leave a dead end.

#### Frontend path (default)

```
seed_baseline (if needed; greenfield → start_first_revision_from_prompt → POLL get_cursor_agent)
→ set_release_scope (if needed)
→ start_scope_implement(target=platform, execution=sequential, sortOrder set)
→ POLL get_scope_implement_* / list_versions  (can be HOURS)
→ start_preview → POLL get_preview_status
   (won't boot → get_preview_manifest / update_preview_manifest / update_preview_env)
→ get_preview_snapshot (changed routes) → show images
→ optional fidelity_loop / migrate_frontend
→ optional client share: share_client_link_preview | create_preview_direct_link (ECS)
→ optional client feedback path
```

#### Backend path (only if goal/user names Backend Code / development)

```
get_project_conventions / get_project_schema_inventory   (extend existing models)
→ backend_code_chat_get_session
→ backend_code_chat_send_message(prompt=…, mode=agent)
→ POLL backend_code_chat_get_session
→ development scope implement: get_scope_schema_alignment_report per run
→ optional generate_understand_graph / run_infra_analysis
```

Lock after development implement uses `skipLockAgentOperations: true`.

#### Cloud path (if in goal)

```
get_deploy_map / prepare_deploy_map / patch_deploy_map
→ run_environment_scan (optional)
→ backend_cloud_deploy_preflight → start_backend_cloud_deploy
   (or CI/CD: get_project_cicd → enable_project_cicd → [user-confirmed] create_project_cicd
    → sync_project_cicd_secrets → run_project_cicd)
→ POLL get_backend_cloud_deploy_run
→ list_deploy_monitors → regression? get_deploy_monitor → [confirm] spawn_deploy_regression_fix_agent
→ optional cloud_debug_chat_* / infra_chat_*
```

### 4.4 Validate — QA Chat + feedback + rewind

Prefer website QA Chat ([qa-chat.md](qa-chat.md)):

```
qa_chat_workspace → qa_chat_create → qa_browser_set_selection
→ qa_chat_send_message(createTests?) → POLL qa_chat_get / qa_chat_agent_status
→ qa_chat_run_tests(mode, autoHeal?) → POLL qa_chat_test_run_status
→ fails → create_feedback OR move_qa_report_to_feedback → start_feedback_ai_fix
→ optional visual / Client Link verify / Sentry import
→ start_preview → get_preview_snapshot / re-QA
```

Mac alternate: `generate_qa_tests` → `run_qa_tests`.

**New GrowthOS fix ask:** always `create_feedback` (new UUID). Do **not**
`update_feedback` an unrelated old row.

**Rewind:** open defects with fixable scope → NEXT_ACTION back to Build.

### 4.5 Ship — lock and open next cycle

```
lock_release(confirm=true [, skipLockAgentOperations])
→ get_release_lock_status until locked && !agentActive  (~30 min)
→ list_releases → identify NEW active
→ seed_release_from_prior(mode=baseline_copy) on NEW id
→ if has_environments: NEXT_ACTION cloud_deploy_or_ask; else continue Build/Plan
```

Never implement/seed on locked id.

### 4.6 Deploy — only when environments exist

```
get_deploy_map
→ no environments? → DEPLOY: n/a  (stop — do not ask, do not run deploy tools)
→ has environments + ready → preflight → start_backend_cloud_deploy | run_project_cicd
   → POLL → list_deploy_monitors → DEPLOY: done
→ has environments + unclear → ASK once → DEPLOY: asked | skipped
```

Continuous product goals rarely `complete` at ship — only when the **user goal**
ends (e.g. “ship 1.2.0 and stop”). Deploy gate matters only when envs exist.
Otherwise:

```
GOAL_STATUS: in_progress
NEXT_ACTION: seed_next_cycle | implement_scope | plan_backlog | cloud_deploy_or_ask
```

---

## 5. Continuous release generation (24×7)

For goals like “keep shipping improvements”:

1. Maintain a **working backlog** (suggestions + goal-derived stories). Each feature-shaped item is a closed journey before it is scheduled.
2. Each cycle: one closed journey on active → implement → QA walks that journey → lock → seed.
3. Prefer one closed journey per cycle over a giant batch, and over a partial screen.
4. Cap work per cycle (e.g. 1–5 stories that together finish that journey) for safer locks.
5. After seed, pick next unfinished scope; if scope empty, generate suggestions
   then apply before idling.
6. Idle only if: no suggestions, no open feedback, goal says “stop when clean”,
   and preview/QA green → then `GOAL_STATUS: complete` or wait for new backlog.

**Never** call complete just because one lock succeeded mid-goal.

---

## 6. Recovery matrix

| Symptom                                  | Action                                                                                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Error: aborted` / request timed out     | Transient — re-poll same status tool same turn (2–3×). Do **not** ask user to type `continue`. If still flaky: `RESUME:` + poll first next tick. Abort ≠ job failed — check if LaunchPad job still running |
| Bash sleep / “wait N minutes” urge       | Forbidden — short MCP poll cadence (5–15s) or durable `RESUME:` only                                                                                                                                       |
| Agent / conversion not found             | Poll `list_versions`, implement active, preview — continue if Rn advanced                                                                                                                                  |
| Implement failed mid-queue               | Inspect run; re-run remaining items with sortOrder; don't re-seed                                                                                                                                          |
| Preview stuck / login load               | Mock creds; restart_preview; hard retry; capture evidence                                                                                                                                                  |
| Seed failed                              | Retry once; no prior tagged baseline → `start_first_revision_from_prompt` / `create_empty_react_revision`                                                                                                  |
| Preview won't boot (wrong command/port)  | `get_preview_manifest` → `update_preview_manifest`; last resort `redetect_preview_manifest` (`confirm`)                                                                                                    |
| Client Link build check failed           | Read `failedCommand` + log tail → fix in Build → re-run verify                                                                                                                                             |
| Development implement off-schema         | `get_scope_schema_alignment_report` → fix duplicates/missing FKs before lock                                                                                                                               |
| Deploy monitor `regression`              | `get_deploy_monitor`; with user intent `spawn_deploy_regression_fix_agent` (`confirm`)                                                                                                                     |
| Lock agent stuck                         | Keep poll lock status; RESUME poll_lock; do not work locked id                                                                                                                                             |
| Double active (anomaly)                  | Prefer locking/clarifying; don't create third                                                                                                                                                              |
| 401/403                                  | blocked_auth                                                                                                                                                                                               |
| Budget exceeded                          | Report spend tools; stop expensive agents                                                                                                                                                                  |
| Scope empty after lock                   | Expand plan / suggestions before implementing blank                                                                                                                                                        |
| QA timeout                               | retry_qa_generation                                                                                                                                                                                        |
| Feedback AI fix failed                   | clarify_feedback_ai_fix or residual note + continue other work                                                                                                                                             |
| New bug asked but agent updated old UUID | Stop; `create_feedback` with the new description; fix the new UUID                                                                                                                                         |
| Cursor not ready                         | get_cursor_status / sync; blocked if required                                                                                                                                                              |
| No environments on deploy map            | `DEPLOY: n/a` — do not ask; continue without deploy                                                                                                                                                        |
| Has envs but readiness unclear           | Ask once; record asked/skipped                                                                                                                                                                             |

Retries: **max 2** automatic per action family per cycle, then residual + different tactic or ask.

---

## 7. Poll budgets

Jobs may take long wall-clock time. That is fine. **Sleep theater is not** — never bash `sleep`, never “I’ll check in 5 minutes.” Use short MCP polls or park with `RESUME:`.

| Job class                  | In-tick preference                         | Cross-tick park            |
| -------------------------- | ------------------------------------------ | -------------------------- |
| Preview start              | Always poll to ready                       | Rare                       |
| Feedback AI fix            | Always poll                                | Rare                       |
| Seed                       | Poll versions until Rn                     | Rare                       |
| Lock agent                 | Keep short-cadence polling while running   | RESUME poll_lock if needed |
| Scope implement multi-item | Keep polling; park only if poll budget hit | RESUME poll_implement      |
| Cloud deploy / CI/CD run   | Poll to terminal                           | RESUME poll_deploy         |
| Client Link verify         | Poll to terminal                           | Rare                       |
| QA import / export         | Poll job status                            | RESUME poll_qa             |
| Migrate/fidelity           | Poll then re-compare in-tick               | RESUME poll_migrate        |

Poll interval: **5–15s** by default; backoff to ~30s after the first minute for long jobs (still keep going). Never end a turn with idle wait and no `RESUME:`.

---

## 8. RESUME schema

```
RESUME: projectId=<int> releaseId=<int> revisionId=<id?> runId=<id?> agentId=<id?> conversionId=<id?> step=<poll_implement|poll_migrate|poll_lock|poll_preview|poll_qa|poll_deploy|poll_feedback|poll_backend|discover|plan|build|validate|ship> next=<mcp_tool_name>
```

Next tick: parse → call `next` → continue state machine (do **not** reset Discover).

---

## 9. Example full night loop (agent narration strip)

1. Sense: active=1.0.4, Rn none → seed baseline → R1
2. Scope 3 clarified stories → sequential implement → short-cadence poll (or `RESUME:`) → R2 R3
3. Preview ready → QA chat → 2 fails → feedback AI fix → poll → re-preview
4. Green → lock → short-cadence poll → active 1.0.5 empty → seed
5. New stories from suggestions → implement…

Status ends each tick with `GOAL_STATUS: in_progress` until goal says stop.

---

## 10. Relationship to other references

| Need                           | File              |
| ------------------------------ | ----------------- |
| Tool names by phase            | tool-map.md       |
| Exact sequences + JSON samples | workflows.md      |
| Website QA Chat / GrowthOS QA  | qa-chat.md        |
| Debugging / diagnose / fix     | debugging.md      |
| Release/revision theory        | platform-model.md |
| Validation gotchas             | pitfalls.md       |
