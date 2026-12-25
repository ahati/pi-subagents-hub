# pi-subagents-hub

A [pi](https://pi.dev) extension that brings **Claude Code-style autonomous sub-agents and workflow orchestration** to pi. Spawn specialized agents that run in isolated sessions — each with its own tools, system prompt, model, and thinking level. Run them in the background (the default) or block on them, steer them mid-run, resume completed sessions, and define your own custom agent types. When the orchestration shouldn't be improvised, hand a deterministic JavaScript script to the `SubagentWorkflow` tool — `agent()`, `parallel()`, `pipeline()` — and scripts written for Claude Code's `Workflow` tool run here unchanged.

> **This is a fork** of [tintinweb/pi-subagents](https://github.com/tintinweb/pi-subagents), carrying UI-layer enhancements **and** functional additions upstream does not have — most notably global [`/pause`](#commands) and [`/continue`](#commands), which park every running agent across a quit and reload. See [What this fork adds](#what-this-fork-adds). Install instructions for the fork are in [Install](#install).

> **NOTE** Respecting upstream contribution guidelines, AI assisted large un-reviewed changes were not submitted upstream.

| Windowed View (90% × 70%) | Full-Screen View (`f`) |
|:---:|:---:|
| ![Agent Hub Windowed](https://raw.githubusercontent.com/ahati/pi-subagents-hub/master/media/Screenshot-HUB-Windowed.png) | ![Agent Hub Full-screen](https://raw.githubusercontent.com/ahati/pi-subagents-hub/master/media/Screenshot-Hub-FC.png) |

## What this fork adds

### Functional additions
- **Global `/pause` and `/continue` that survive quitting pi** — `/pause` parks the main agent's turn at its next boundary (before a pending tool call or the next model request — nothing in flight is killed), every active top-level agent with the nested children it owns — background and foreground alike, so nothing in a parked tree runs — and active workflow runs, writing one row per agent, nested child, or workflow run to a per-session manifest at `<cwd>/.pi/subagent-pauses/<sessionId>.json` — its session file when it has one, otherwise a respawn recipe (the original prompt plus the invocation the record held), or the workflow script and journal path — so the session can be exited right after; `/continue` — which never sends a prompt — reopens the gates and resumes paused runs in this session, or — after the session is loaded again — continues the parked main turn (pending tool calls execute first), revives session-backed agents from their persisted session files (a paused parent's nested children are restored under its revived id), re-runs session-less ones from scratch, and relaunches workflow runs from their journal replay with handles and aliases reclaimed. Loading a session with parked work hints `N subagents paused here` and/or `N workflow runs paused here — /continue to resume`. Upstream has no pause, resume, or revive at all — the whole family, and everything that crosses a process boundary, is fork-only. Cross-restart `/continue` serializes the main-turn continuation with an exclusive lock file beside the manifest; the manifest directory must support exclusive file creation and deletion. A lock record that is still being written is retried briefly; one that stays malformed fails closed with the exact path to inspect.
- **Universal durable execution engine via `@earendil-works/pi-durable`** — Subagents run exclusively on `pi-durable`'s `Harness` engine with native task scheduling, transactional state management, and crash resilience. Built-in coding tools (`read`, `write`, `edit`, `bash`) are powered by `@earendil-works/pi-durable/tools`, while workspace extensions, MCP servers, and nested orchestration tools (`Agent`, `get_subagent_result`, `steer_subagent`, `ask_parent`) are bridged into durable tool registrations.

### Visual support for nested agents
- **Nested subagent hierarchy in Agent Hub** — Child subagents spawned by custom agents via `allowed_subagents` are fully visible and manageable in the hub roster (upstream filtered them out):
  - **Tree hierarchy**: Immediate child agents render indented beneath their parent with `├─`/`└─` branch glyphs, displaying their live transcript, state glyphs, and tool activity upon selection.
  - **Direct child control**: Steer a child agent inline with `Enter`, terminate with two-press `x` (or `k`), and inspect its execution stream via `l` (`p` pause is gracefully refused with an explanatory note since children are lifecycle-bound to their parent).
  - **Deep delegation drill-down**: Deeper descendants (grandchildren and beyond) display a flush-right delegation badge (`↳N`). Pressing `→` drills down into that child's scope (windowing the roster to its hierarchy), while `←` or `Esc` ascends back up.

### Improved Agent Hub (`Agents & Workflows`)
- **Unified multi-page window** — Replaces fragmented popups and detached inspector overlays with a cohesive, deep-linked multi-page hub:
  - **Page grammar**: Seamlessly navigate between the grouped roster (**R**), workflow run overviews (**W**), workflow agent conversations (**WA**), and detailed execution logs (**SL** / **SAL** / **L**).
  - **Draggable pane divider**: Click and drag the split divider horizontally with the mouse to adjust the master list and detail pane widths. The center of the divider features shaded grip handles (`▒` idle, `▓` while actively dragging in accent color), clamped between 18 columns (`MASTER_LIST_WIDTH`) and 50% window width, persisting your chosen width across views and reloads.
  - **Comprehensive mouse support**: Interactive mouse wheel scrolling and divider dragging work across **both** TUI modes — native event dispatching in fullscreen mode, and automatic terminal mouse reporting capture/restore in regular TUI mode.
  - **Pi-native styling**: Edge-to-edge rules without outer box rails and native token highlights (`uiStyle: "pi"`, the default) or Claude Code-compatible rounded box frames (`uiStyle: "claude"`).
  - **Live activity streaming**: Tool executions stream live subtext (`editing src/auth.ts`, `searching 'cleanup'`) with output lines preserved between model turns, rather than raw unformatted tool dumps.
  - **Popup and full-screen twins**: Press **`f`** at any time to toggle between the 90%×70% centered popup twin and the full-screen window, preserving active page, scroll offsets, selection, and filter state.
  - **Detailed agentic log**: Tool calls render as `⏺ name(key-arg)` with results paired inline (`✓`/`✗` plus a preview; `o`/`ctrl+o` expands rich blocks in place, `m` cycles full/preview), thinking blocks as receded `✻` previews, and pending calls marked.
  - **Main-window-quality tool rendering**: Tool calls and results render with pi's own per-tool renderers (edit diffs, highlighted reads, bash command blocks), wired identically to the main transcript.
  - **FleetView mirror key**: `→` closes the FleetView, mirroring `←`/`↓`.

### Codebase maintainability & architectural refactoring
- **Centralized window chrome (`src/ui/window-frame.ts`)** — Consolidated four redundant implementations of border rendering, layout arithmetic, split rules, and footer fittings into a single layout engine shared across the hub, conversation viewer, and menus.
- **Decomposed hub architecture (`src/ui/hub/`)** — Refactored the monolithic agent hub into specialized, decoupled modules:
  - `hub-data.ts`: Roster grouping, stable sort order, and child tree derivation
  - `hub-panes.ts`: Left and right pane line builders and split row assembly
  - `hub-input.ts`: Input routing, filter interaction, and mouse event dispatching
  - `hub-headers.ts`: Standardized 3-row identity blocks across pages
  - `hub-footer.ts`: Two-slot adaptive footer bands that drop hints cleanly when narrow
  - `hub-log-view.ts`: Dedicated event log viewer integration
  - `hub-types.ts`: Strongly-typed interfaces for state, geometry, and events
- **Consolidated redundant surfaces** — Retired the standalone ~1,660-line `WorkflowDialog` and legacy detached chat overlay in favor of the unified page model.
- **Unified terminal input handling** — Standardized raw SGR mouse event parsing in `terminal-mouse.ts` and user-configurable viewer keys in `viewer-keys.ts`.
- **SOLID architectural refactoring**:
  - **Single Responsibility Principle (SRP)**: Extracted worktree allocation, branch cleanup with commit notes, and worktree pruning out of the monolithic `AgentManager` into a dedicated `WorktreeCoordinator` (`src/manager/worktree-coordinator.ts`). Decomposed the 530+ line `runAgent` session runner into a five-stage modular pipeline (`prepareAgentSystemPrompt`, `createRunnerResourceLoader`, `buildSessionToolLoadout`, `createAndBindSession`, `executeAgentPrompt`).
  - **Interface Segregation Principle (ISP)**: Segregated fat dependency interfaces (`LifecycleDeps` in `src/entry/session-lifecycle.ts` and `AgentToolDeps` in `src/tools/agent-tool.ts`) into cohesive role-based contracts (`AgentLifecycleState`, `AgentLifecycleActions`, `AgentLifecycleFeatures`, `AgentToolPresentationDeps`, `AgentToolSpawnDeps`).
  - **Dead code and unused export cleanup**: Eliminated obsolete tail and grouping helpers (`hubAgents`, `childAgentsOf`, `lastNonEmptyLine`, `MIN_BODY_ROWS`, `DEFAULT_AGENT_NAMES`, `WORKFLOW_TICK_MS`), removed duplicate dependencies, and trimmed unused exports across commands and tools.

> Regular TUI mode has no mouse support of its own — pi only parses mouse input in `tuiMode: "fullscreen"` (in regular mode the terminal owns the wheel for its scrollback). The panel therefore enables mouse reporting itself while it is open and restores the terminal when it closes.

## Features

- **Claude Code look & feel** — same tool names, calling conventions, and UI patterns (`Agent`, `get_subagent_result`, `steer_subagent`) — feels native
- **Parallel background agents** — spawn multiple agents that run concurrently with automatic queuing (configurable concurrency limit, default 10) and completion notifications that reach the parent at its next boundary, several at once when they finish together
- **FleetView & nested subagents tree** — Claude Code-style navigable list of `main` + running subagents rendered below the editor. Automatically expands by default, re-expands when agents or workflow runs are added or removed, and displays nested child subagents indented with tree branches (`├─ ` / `└─ `). Press `↓` (or `←`) at an empty prompt to jump in, `↑`/`↓` to move the selection, `Enter` to open the selected agent's live, auto-updating conversation, `Esc` to return. Toggle via `/agents → Settings → Fleet view`
- **Conversation viewer** — open any agent's full conversation as a live transcript inside the agent hub (auto-follows new content; scroll up to pause the follow). Steer a running agent inline by pressing `Enter` to open a composer, typing, then `Enter` to send (`Esc` or an empty submit returns). The composer shows sending progress and keeps the draft with an error if delivery fails. Accepted messages appear in the live conversation and redirect the agent after its current tool. Press `b` on a running foreground `Agent` call to hand that run to the background (see [Sending a foreground agent to the background](#sending-a-foreground-agent-to-the-background)). Stop a still-running agent by pressing `x` (then `x` again to confirm) — steer and stop both work for background agents too. Assistant text renders as Markdown. Scroll-to-top and scroll-to-bottom follow `tui.altScreen.top`/`tui.altScreen.bottom` (`Ctrl+Home`/`Ctrl+End` by default, with `Home`/`End` as aliases).
- **Custom agent types** — define agents in `.pi/agents/<name>.md` or `.agents/agents/<name>.md` (project) or globally, with YAML frontmatter: custom system prompts, model selection, thinking levels, tool restrictions, and Claude Code-compatible colored name badges
- **Package-shipped agents** — a pi package can declare its own subagents (and workflow scripts) with `"pi": { "subagents": { "agents": ["./agents"] } }` in its `package.json`, so `pi install` is the whole setup: no copying files into `.pi/agents/` on every machine or container start. Only packages pi has actually installed are read (never `node_modules`), package definitions rank below every agent you wrote, and `/agents` shows them read-only with Eject and Disable. Narrow or switch it off with `packageAgents` / `packageWorkflows`. **[Full guide](https://github.com/tintinweb/pi-subagents/blob/master/docs/packages.md)**
- **Nested subagents** — the built-in `general-purpose` agent can delegate to subagents of its own, as in Claude Code; `Explore` and `Plan` cannot, and a custom agent opts in by setting `allowed_subagents`. A delegating agent gets its own ownership-scoped `Agent`, `get_subagent_result`, and `steer_subagent` tools, depth-capped from the main session (default 2). It can control only its own children, waits for its background ones to report before it finishes, and their transcripts and token spend roll up to it. Separately, **every** non-isolated subagent at any depth gets `ask_parent` and `answer_subagent`: a child stuck on an ambiguity can ask its owner instead of guessing — the question reaches the nearest ancestor that can actually answer (or the main session), the child states its assumption and keeps working, and the answer arrives mid-run as a steering message — no delegation rights or depth headroom required. The allowlist remains a privilege boundary for delegation — a child runs with its own tools, so pick it as carefully as `tools:` itself
- **Agent mentions** — subagents are first-class: type `@explore also check the RPC path` at the prompt and it goes to that agent instead of the main model, without a word of it entering the chat. One syntax covers the whole lifecycle — message it while it runs, resume it once it has finished, reopen its session from disk long after that, or start it if it never ran. Mentioning an agent that isn't running spawns it through an off-screen clone of the conversation, so it gets Claude Code's context-written prompt and a real `Agent` tool call without a word of it reaching the chat; `direct` mode starts it here from your text instead, with no model call at all. The orchestrator can `name` an agent so you address it as `@auth-audit`, and handles work in `steer_subagent`/`get_subagent_result` too. `@` completes live agents, resumable ones, and startable types alongside pi's file completion; `@main` forces text back to the main model. Toggle via `/agents → Settings → Agent mentions`
- **Scripted workflows** — a `SubagentWorkflow` tool that runs a deterministic JavaScript script orchestrating many subagents: `agent()`, `parallel()`, `pipeline()`, `phase()`, `log()` and `args`, with a pure-literal `meta` block declaring the phases. `pipeline()` has no barrier between stages, so one item can be in a later stage while another is still in the first — unlike `parallel()`, which idles every fast agent until the slowest finishes. Runs in the background with a live card, inspectable via `/agents → Workflows` or by selecting the run in FleetView. `agent()` also takes `gate: "npm test"` to verify a child by running a command (inside its worktree, when isolated) rather than asking another model, `gateMode: "report"` to get its `{ passed, exitCode, output }` verdict back without failing the call so a script can repair and retry, and `resume: "<label>"` to continue a child instead of re-paying its context. Scripts run in a `node:vm` sandbox on a worker thread where `Date.now()`, `Math.random()` and `eval` throw. On by default, but it stands down for company: if another extension already provides a `Workflow` or `SubagentWorkflow` tool, this one warns and disables itself for the session rather than offering the model two orchestrators. Pin it either way with `"workflowsEnabled"` in `subagents.json` or `/agents → Settings → Workflows`. A script written for Claude Code's `Workflow` tool runs here unchanged: same globals, `schema` returns a validated object exactly as it does there, `budget` is present and always reports no token target (pi has no such directive) so its `budget.total`-guarded patterns still take the branch they were written for, and nested `workflow()` composes saved workflows one level deep. **[Full guide](https://github.com/tintinweb/pi-subagents/blob/master/docs/workflows.md)**
- **Live context display** — the percentage uses the latest successful response's input, output, and cache tokens rather than lifetime spend. Empty usage and failed or aborted responses do not replace the last valid measurement; compaction and native continuation invalidate it.
- **Mid-run steering** — inject messages into running agents to redirect their work without restarting
- **Pause, resume, revive** — `/agents pause [handle]` parks active agents at their next run boundary while keeping their records and sessions (no argument: every active top-level agent and the nested children it owns, foreground ones included), `/agents resume [handle]` reopens their gates — no continuation prompt is ever sent (no argument: all of them, re-queued through the concurrency pool), and `/agents revive [handle]` reopens an evicted agent's conversation from disk (no argument: a newest-first picker). A parked agent hands its concurrency slot back for as long as it is parked, so a wall of them cannot starve the queue, and a resume re-takes the slot before reopening the gate — if the pool has filled up it waits its turn in the queue. A top-level foreground agent the main turn is blocked on, worktree-isolated runs (whose own subtree keeps running with them), and agents owned by another agent or a workflow refuse to pause *directly* — a parent pauses its children with itself, foreground ones included, and `/continue` resumes them so their results unblock it (in session the child continues its own transcript; after a restart it has no manifest row, so the parent's healed spawn call runs it again from scratch); paused agents render `‖`, are exempt from the 10-minute record GC, and are swept on `/new` like every other agent. All three also appear in the `/agents` menu when they have something to act on, and `p` in FleetView and the agent hub pauses/resumes the selected (or viewed) agent. The global [`/pause` / `/continue`](#commands) pair adds the cross-restart dimension: park everything, quit pi, reload the session, and continue the parked agents there
- **Session resume** — pick up where an agent left off, preserving full conversation context. Resumes detached by default and notifies you on completion, just like a fresh spawn; pass `run_in_background: false` to block and get the result inline. A foreground resume of a running or queued agent is refused; use `steer_subagent` while the run is live. `resume` accepts the agent id, its name, or its type handle; an agent whose live record is gone reopens from its saved session under the same id.
- **Lost-work notices** — if pi crashes, quits, reloads or switches sessions while a top-level background agent or a `SubagentWorkflow` run is going, the next session reports each one once, with your next message. The notice says how to continue it (`Agent({ resume })` or `resumeFromRunId`) and points at the agent’s transcript while it is still on disk. Nothing restarts on its own, and parked (`/pause`) work is reported by the pause hint instead.
- **Context files in replace-mode agents** — a `replace`-mode subagent receives the global and project `AGENTS.md` / `CLAUDE.md` files your main session loaded, as a Claude Code subagent gets `CLAUDE.md`; `no_context_files: true` (or Claude Code’s `omitClaudeMd`) opts one out, `Explore` and `Plan` opt out by default, and `--no-context-files` turns them off for every subagent. Append-mode agents inherit them through the parent prompt unchanged.
- **Agent tool switch** — set `agentToolExposure: "off"` (or run `/agents tool off` for one session) to take the `Agent` tool away from the model; workflows, `@type` mentions, running agents, scheduling and RPC keep working. The session’s choice is remembered across resume and reload.
- **Graceful turn limits** — agents get a "wrap up" warning before hard abort, producing clean partial results instead of cut-off output
- **Case-insensitive agent types** — `"explore"`, `"Explore"`, `"EXPLORE"` all work. A type that doesn't resolve to exactly one *enabled* agent — unknown, disabled, or ambiguous between two agents differing only by case — falls back to general-purpose with a note, or is refused outright under [`fallbackSubagent: none`](#persistent-settings)
- **Fuzzy model selection** — specify models by name (`"haiku"`, `"sonnet"`) instead of full IDs, with automatic filtering to only available/configured models
- **Context inheritance** — optionally fork the parent conversation into a sub-agent so it knows what's been discussed
- **Persistent agent memory** — three scopes (project, local, user) with automatic read-only fallback for agents without write tools
- **Git worktree isolation** — run agents in isolated repo copies; changes auto-committed to branches on completion
- **Skill preloading** — inject named skills into agent system prompts, discovered from `.pi/skills/`, `.agents/skills/`, and global locations (Pi-standard `<name>/SKILL.md` directory layout supported)
- **Tool denylist** — block specific tools via `disallowed_tools` (or Claude Code's `disallowedTools`) frontmatter
- **Styled completion notifications** — background agent results render as themed, compact notification boxes (icon, stats, result preview) instead of raw XML. Expandable to show the whole report, or a failed agent's error body when it wrote none. Group completions render each agent individually
- **Event bus** — lifecycle events (`subagents:created`, `started`, `completed`, `failed`, `steered`, `paused`, `resumed`, `compacted`), child-session events (`subagents:child:session-created`, `:bound`, `:disposed`) and a per-message spend ledger (`subagents:usage`) emitted via `pi.events`, enabling other extensions to react to sub-agent activity
- **Cross-extension RPC** — other pi extensions can spawn, stop, steer, pause/resume, and join subagents via the `pi.events` event bus (`subagents:rpc:ping`, `subagents:rpc:spawn`, `subagents:rpc:stop`, `subagents:rpc:pause`, `subagents:rpc:resume`, `subagents:rpc:consume`, `subagents:rpc:steer`, `subagents:rpc:get`, `subagents:rpc:list`, `subagents:rpc:workflow_get`, `subagents:rpc:workflow_list`). Standardized reply envelopes with protocol versioning; the `ping` reply advertises a `capabilities` array naming the request channels this build answers and a `features` list naming the additions that are not channels. Emits `subagents:ready` on session start. **[Full reference](https://github.com/tintinweb/pi-subagents/blob/master/docs/rpc.md)**
- **Schedule subagents** — pass `schedule` to the `Agent` tool to fire on cron / interval / one-shot. Session-scoped jobs with PID-locked persistence; results land via the same `subagent-notification` path as manual background completions; manage via `/agents → Scheduled jobs`
- **Model scope enforcement** — opt-in validation that subagent model choices stay within your pi `enabledModels` allowlist (sourced from `/scoped-models`, with both global and project-local pi settings honored). Caller-supplied out-of-scope → hard error to orchestrator; frontmatter-pinned out-of-scope → warning + runs anyway (frontmatter authoritative). Toggle via `/agents → Settings → Scope models`

## Install

**Install this fork** (git source, tracks `master`):

```bash
pi install git:github.com/ahati/pi-subagents-hub@master
```

Update later with `pi update git:github.com/ahati/pi-subagents-hub@master`.

A `prepare` script compiles `dist/` during that install, and pi loads the compiled `./dist/index.js` entry instead of transpiling `./src/index.ts` on every boot ([tintinweb/pi-subagents#279](https://github.com/tintinweb/pi-subagents/pull/279) — thanks [@tobymao](https://github.com/tobymao)). The path-derived extension name is `[dist]`; refer to this extension as `[pi-subagents-hub]` in `extensions:` lists.

**Upstream release** (npm package, without the fork's UI additions):

```bash
pi install npm:@tintinweb/pi-subagents
```

Or load directly for development:

```bash
pi -e ./src/index.ts
```

Requires pi **1.10.0 or newer**: the extension compiles against the 1.10.0 API baseline (readonly `render()` output, pi-durable's tagged `ToolPark` — `{ kind: "sleep" | "wait", … }` flat, with `kind` as the park/result discriminator — and `pi.appendUsage()`, which records a background agent's spend on the session's cost stats). The `peerDependencies` range declares this minimum, so npm flags an older pi at install time.

### Other hosts

This extension is developed and tested against [pi](https://pi.dev).

Third-party adapters report running it elsewhere. These are maintained independently of this project: not tested here, not covered by our CI, and compatibility may break with any release.

- **DeepSeek Harness (`dsh`)** — via an adapter that maps pi's host API onto native DSH agents. Details and reports: [#258](https://github.com/tintinweb/pi-subagents/issues/258)

## Quick Start

The parent agent spawns sub-agents using the `Agent` tool:

```
Agent({
  subagent_type: "Explore",
  prompt: "Find all files that handle authentication",
  description: "Find auth files",
  run_in_background: true,
})
```

Agents run in the background by default: the call returns an ID immediately and notifies you on completion, carrying a preview of the result (use `get_subagent_result` for the full text). Pass `run_in_background: false` to block until the agent finishes and get its full output inline; while it blocks, `ctrl+b` hands it to the background (see below).

### Sending a foreground agent to the background

Press `ctrl+b` while a foreground `Agent` call is running to hand it to the background, as in Claude Code. The same run keeps going — same session, in-flight turn, transcript and worktree — and the blocked call returns the agent ID with the same result a `run_in_background: true` spawn gets. Completion then arrives as the normal background notification, naming the original tool call. After 2 seconds the running call's row shows `(ctrl+b to run in background)`.

- `ctrl+b` hands off every running foreground `Agent` call at once. To hand off just one, press `b` in its conversation viewer (FleetView or `/agents → Running agents`).
- The key is claimed only while such a call is running and the prompt editor has focus; the rest of the time — and in dialogs or the viewer's steering composer — `ctrl+b` is still pi's cursor-left. With FleetView disabled the extension cannot see which component has focus, so it claims the key whenever a call is running.
- One hint shows per batch of parallel calls, on the earliest one still running.
- Esc in the parent no longer reaches a handed-off agent. Stop it from `/agents → Running agents` with `x`.
- It is one-way: there is no way back to foreground.
- Other tool calls in the same assistant message still hold the model's next turn until they finish; pi runs a message's tool calls as one batch.
- Not offered for a foreground call still queued for a slot, a foreground `resume`, a workflow's agents or nested children. There is no automatic timeout.

### Scheduling

Add a `schedule` field to register the agent to fire later instead of running now:

```
Agent({
  subagent_type: "Explore",
  prompt: "Look at recent commits and summarize what changed since last week",
  description: "Weekly commit review",
  schedule: "0 0 9 * * 1",   // 9am every Monday (6-field cron)
})
```

Schedule formats:

- **Cron** — 6-field (`second minute hour day-of-month month day-of-week`), e.g. `"0 0 9 * * 1"` for 9am every Monday, `"0 */15 * * * *"` for every 15 minutes.
- **Interval** — `"5m"`, `"1h"`, `"30s"`, `"2d"`. Fires repeatedly at that interval.
- **One-shot relative** — `"+10m"`, `"+2h"`, `"+1d"`. Fires once at that future time.
- **One-shot absolute** — full ISO timestamp, e.g. `"2026-12-25T09:00:00.000Z"`.

When a schedule fires, the spawn runs in background and its completion notification arrives the same way as a manually-spawned background agent's — your parent agent reasons about the result the same way.

Schedules are **session-scoped**: they reset on `/new` and restore on `/resume`. List and cancel via `/agents → Scheduled jobs` (creation is the `Agent` tool's job — there is no parallel manual-create wizard). Storage at `<cwd>/.pi/subagent-schedules/<sessionId>.json` with PID-based file locking for cross-instance safety.

**Disable the feature entirely**: `/agents → Settings → Scheduling → disabled` removes `schedule` from the `Agent` tool spec (no LLM-context cost), hides the menu entry, and stops any active scheduler. The schema-level removal takes effect on the next pi session; the runtime kill is immediate. Re-enable from the same menu.

Restrictions:
- `schedule` cannot be combined with `inherit_context` (no parent conversation exists at fire time) or `resume` (schedules create fresh agents).
- `run_in_background: false` is refused — scheduled jobs always run in the background. Omitting it, or passing `true`, is fine.
- Scheduled fires bypass the `maxConcurrent` queue so a 5-minute interval cannot be deferred behind long-running manual agents.
- **Headless `pi -p` doesn't wait for scheduled fires that haven't happened yet.** A scheduled agent already running when the turn ends is waited for like any other background work — see [Headless mode](#headless-mode-pi--p).

### Headless mode (`pi -p`)

In print and JSON mode, a turn that ends while background agents or workflows are still running does not end the run. pi-subagents waits for that work at pi's `agent_before_settle` boundary, writes `[pi-subagents] Waiting for background work to finish (…). Press Ctrl+C to exit now.` to stderr, and hands the completions to the model, which reacts in a further turn. The printed answer is that reaction, as with Claude Code's `-p`. The wait has no limit by default; [`headlessWaitMinutes`](#persistent-settings) stops the work after that many minutes instead, and lets pi exit without another turn. Interactive (TUI) and RPC sessions never wait — their completions start a turn through the outbox as usual. Nested background children report to the agent that started them, which waits for them before it ends its run ([Nested subagents](#nested-subagents)).

## UI

### FleetView

While subagents are running, a Claude Code-style navigable list renders **below** the editor (automatically expanded by default, auto-reopening when agents are added or removed):

```
  esc to interrupt · ← for agents · ↓ to manage

  ● main
  ○ orchestrator     Managing refactor team              32s · ↓ 26.4k tokens
    ├─ ○ worker-1    Explore auth module                 11s · ↓ 13.1k tokens
    └─ ○ worker-2    Verify security rules               11s · ↓ 13.1k tokens
```

Running [workflows](#subagentworkflow) appear as a single `workflow` row above the agents, carrying a 20-cell progress bar and the phases currently running — `Fixing (1/2)`, or `Fixing & Testing` when a pipeline has two stages in flight — in place of a description, with the `done/total agents` count, elapsed time and tokens flush right (a narrow terminal loses the bar before it loses the numbers). In the **agent hub roster** the two kinds are grouped instead: a `SUBAGENTS` section (its agents in stable launch order — a settling agent never reshuffles the list under the cursor) and a `WORKFLOWS` section below it, each run row led by the same run-state glyph the agents use (`●` running, `‖` paused, `✓` completed, `✗` failed) and tailed with a right-aligned `done/total` counter; the master cell is identity-only, so the name truncates before the counter does. The section headers take a line but no cursor slot, so `↑`/`↓` crosses them seamlessly. `Enter` on a run opens that run's page inside the hub — its phases and agents in the right pane — with `Esc` back to the roster, rather than a second overlay; `/agents → Workflows` opens the same page directly. A run's own agents are *not* listed separately — they belong to the run, which reports for them, so they are filtered out of the fleet list, the `/agents` menus and `@handle` resolution. Nested child subagents spawned by other subagents appear indented under their parent in FleetView with tree connectors (`├─ ` / `└─ `). Each row's token and cost figures are that agent's own, so a parent's row excludes its children, which have rows of their own; every other surface still reports the rolled-up total. They are also outside the `maxConcurrent` pool: the run has its own concurrency cap, and routing a fan-out through the session pool as well would let one workflow starve everything else. The agents are ordered earliest-launched first, and only agents you can actually open are shown (pending/queued agents with no session yet appear once they start). At an **empty prompt**, press `↓` (or `←`) to move focus from the prompt into the list — the selected row is marked `●`, the rest `○`. The selected row renders in the theme's primary text color rather than the muted/dim treatment of the others; an agent with a configured `color` shows its badge there too, bolded. Each row names the agent itself — its tool-call `name` alias, else its type-derived handle (`general-purpose-2`), else the type's display name — so siblings of one type are distinguishable at a glance; the badge color is still the type's. `↑`/`↓` move the selection, `Enter` opens the selected agent's live conversation overlay (it auto-updates as the agent works), and `Esc` (or `↑` above `main`) returns to the prompt. `→` is `←`'s mirror: it dismisses the list entirely — bar included — until `↓`/`←` recall it or fresh agent activity re-shows it. Selecting `main` returns to the normal view. Inside the overlay, press `Enter` to steer the running agent — type a message and `Enter` to send it (`Esc` or an empty submit returns), and it redirects the agent the same way the `steer_subagent` tool does. On a running foreground `Agent` call, press `b` to hand that run to the background. A viewer stays open when its agent finishes so you can read the final output, and finished agents linger in the list for a few seconds before dropping out. Typing anything at a non-empty prompt behaves normally — the list only captures arrow keys when the prompt is empty. Opening the agent hub from the list — `Enter` on an agent or workflow, or from `/agents` — collapses the bar for as long as the hub is up, popup and full-screen alike; it comes back exactly as it was (dismissal included) when the hub closes. `p` pauses the selected agent (or resumes a paused one — the same toggle the hub's roster offers) and is inert on settled rows. Disable it entirely via `/agents → Settings → Fleet view`.

### Agent mentions

Subagents are addressable. Every agent has a typeable handle — the agent type, lowercased, numbered when instances collide (`explore`, `explore-2`) — and `@handle <message>` at the prompt talks to that agent, whatever state it happens to be in. Type `@` to pick one:

```
❯ @
  @auth-audit     send message · Explore · running · audit the auth flow
  @explore-2      send message · running · find flaky tests
  @code-review    resume · code-review · check the diff
  @plan           start agent · Software architect agent for designing implementation plans.
  index.ts        src/index.ts                        ← pi's own file rows, still there
  index.d.ts      dist/index.d.ts
```

The handle names the **agent**, not one process, so a single syntax covers its whole lifecycle:

| State | `@explore fix the flaky test` does |
|-------|-----------------------------------|
| running or queued | sends the message into its conversation, exactly as `steer_subagent` would |
| finished | **resumes** it in the background from its existing session, continuing where it left off |
| finished long ago, record gone | **reopens** its session from disk and continues there |
| never started | **starts** it — by default, through a clone of this conversation ([below](#starting-a-new-agent)) |

No turn is ever spent in the main conversation, and nothing about the mention enters the chat. The answer comes back as the ordinary background-completion notification, so the main model can relay it.

#### Starting a new agent

Claude Code does not start a mentioned agent itself. `@agent-<type>` becomes an *attachment* appending a `<system-reminder>` to your prompt — "the user has expressed a desire to invoke the agent X; please invoke the agent appropriately, passing in the required context to it" — and the main model makes the tool call. There is no tool forcing and no allowed-tools narrowing: the mention constrains *which* agent, not what it is told. So the model writes the agent's prompt, giving it the conversation context a cold spawn lacks.

The cost is a visible turn — the model's reasoning and its tool block, narrating a decision you already made by typing the handle. This extension keeps the mechanism and moves it off-screen. The conversation is copied into a throwaway in-memory session, that clone takes the turn holding only the `Agent` tool, and what it starts is an ordinary top-level agent:

```
@cyan whats your favorite color        →  (nothing in the chat)
  └─ clone of this conversation, off-screen
       └─ Agent(subagent_type: "cyan", prompt: …)
            ▸ Cyan Agent   favorite color        ← widget, fleet row, handle
```

It is a literal clone — the session's own entries and the same system prompt, not [`inherit_context`](#agent-frontmatter)'s text rendering of them — taken from memory and compaction-aware, so what the copy reads is what the main model is working from. The clone gets one tool and one job; it cannot read, write or run anything, because an invisible turn with the full toolset could do invisible work. The agent it starts is attributed to the *real* session, so its transcript and `rootSessionId` land where they would have anyway, and it carries no `tool-use-id` — the main conversation never issued one.

| Mode | `@plan sketch the migration`, with no Plan agent running |
|------|----------------------------------------------------------|
| `model` (default) | a clone of this conversation takes the turn off-screen and calls `Agent`, so the agent starts with a prompt **written from the conversation**. Nothing reaches the chat but a `Prompting @plan…` toast — the wording marks the wait for that turn, where `direct`'s `Started @plan` means it is already running |
| `direct` | the agent starts here, immediately, with your message verbatim as its prompt (after this conversation, if its file sets `inherit_context`). No model call at all, so no latency before it begins |
| `off` | `@` means only "attach a file" again |

Either way the started agent honours its own frontmatter — `model:`, `thinking:`, `max_turns:` all apply, since neither path passes them and the agent's config wins, and `inherit_context: true` hands it this conversation even in `direct` mode. Mentioning something as the very first thing in a session works: there is simply no history to carry, and the clone still runs on your model and system prompt. If it cannot deliver at all — a model can always answer in prose instead of calling the tool — the agent is started directly with your text and the toast says so, rather than leaving you with nothing running.

`model` is also the only mode that works outside the TUI: `pi -p '@plan the migration'` clones, spawns, and reports through the normal completion path, where a direct start would have detached the agent and printed nothing. Messaging and resuming stay TUI-only for that reason, in both modes.

Two things to weigh against `direct`: the clone re-sends the whole conversation, and the agent does not start until that turn finishes.

**Named agents.** The `Agent` tool takes an optional `name`, so the orchestrator can call one `auth-audit` instead of leaving you to tell `@explore-2` from `@explore-3`. The alias leads every roster surface — FleetView, the agent hub (roster page and its conversation pane), the conversation viewer header and the Agent tool call header — with the type-derived handle as the fallback and the type's display name last, so two same-type agents no longer render under one identical label; the badge color stays the type's. A name is *additive*: the type-derived handle is still assigned, so `@explore` keeps reaching that agent rather than starting a second one beside it. Both names share one namespace — an alias can never shadow a live handle or the reverse — and the popup shows one row per agent, under its alias, with the type moved into the description. `steer_subagent` and `get_subagent_result` accept a handle too, so you and the model address agents the same way.

**Resuming much later.** Because subagent sessions are persisted by default ([`rememberAgents`](#persistent-settings)), a handle keeps working after the agent's in-memory record is evicted: `@explore anything else?` reopens the conversation from disk, under the agent's own id. It also survives `/reload`, a restart and reopening the session, since session start rebuilds the names from the session's saved records. Only the *definition* is re-resolved, so a continuation runs under the agent type's current frontmatter, not the one the first run used. If the type has since been deleted or disabled, the resume is refused rather than falling back to another agent — re-enable it and the handle works again. Names from an evicted agent stay reserved, so a later Explore becomes `explore-2` rather than shadowing something you can still reach; the 100 most recent are kept. `/new` starts with none, and switching sessions brings back the names of the session you switch to. A resumed agent takes those names back, so `@explore` keeps meaning the same conversation. An agent whose session was only ever in memory leaves nothing to reopen, and the mention starts a fresh one instead; if the session file has since been deleted, the mention says so and frees the handle rather than silently sending your message to a new agent.

The grammar mirrors Claude Code's, and is deliberately narrow so nothing gets swallowed by accident:

| Input | Goes to |
|-------|---------|
| `@explore fix the flaky test` | the `explore` agent |
| `@agent-explore fix the flaky test` | the same agent — Claude Code's manual spelling, accepted as a synonym |
| `@main @explore is not a mention` | the main model, with `@main ` stripped — the escape hatch |
| `@explore` (no message) | the main model — a bare handle is never a send |
| `hey @explore look at this` | the main model — only a **leading** mention is routed |
| `@src/index.ts summarize this` | the main model, with pi's normal file attachment |
| `@nosuchagent hello` | the main model, verbatim — no agent, no type, no interception |

While an agent is live its handle addresses *it*, so `@explore` never starts a second Explore alongside a running one — use the `Agent` tool for deliberate parallelism. `@<agent-id>` works too. `main` is reserved and can never be an agent's handle (a type slugging to it gets `main-2`); handles are capped at 64 characters. A handle written as typed always wins over the `@agent-` form, so an agent genuinely called `agent-explore` stays reachable. [Nested subagents](#nested-subagents) are not addressable — they are hidden from every top-level surface and only their owner may steer them, so a handle that would name one starts a fresh top-level agent instead of reaching through that boundary. Suggestions list live agents first, then resumable ones, then startable types — and then pi's own file rows, in the same popup: `@` stays the file picker it always was, and the handles are added to it rather than replacing it. Disable the whole thing via `/agents → Settings → Agent mentions`.

A `direct`-mode start takes the non-tool spawn path shared with the scheduler and cross-extension RPC, so — like those — it writes no `.output` transcript. That is the trade for skipping the model call: a `model`-mode start goes through the real `Agent` tool and keeps everything. Live tool activity and the turn counter are *not* part of that trade — a direct start renders them like any other agent. A mention-*resumed* agent goes through the full resume wiring and keeps both in either mode.

Individual agent results render Claude Code-style in the conversation:

| State | Example |
|-------|---------|
| **Running** | `⠹ ↻3≤30 · 3 tool uses · 12.4k token (8%)` / `⎿ reading src/auth.ts, searching 'token'…` |
| **Completed** | `✓ ↻8 · 5 tool uses · 33.8k token (62%) · 12s` / `⎿ Done` |
| **Wrapped up** | `✓ ↻50≤50 · 50 tool uses · 89.1k token (84% · ⇊2) · 45s` / `⎿ Wrapped up (turn limit)` |
| **Stopped** | `■ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Stopped` |
| **Error** | `✗ ↻3 · 3 tool uses · 12.4k token (8%)` / `⎿ Error: timeout` |
| **Aborted** | `✗ ↻55≤50 · 55 tool uses · 102.3k token (95% · ⇊3)` / `⎿ Aborted (max turns exceeded)` |

Completed results can be expanded (ctrl+o in pi) to show the full agent output inline. The conversation viewer honors the same toggle for the agent's own tool output: rich-rendered blocks collapse to a preview with pi's own "ctrl+o to expand" hint, and the key — resolved through the user's `app.tools.expand` binding — flips them to full output; plain `o` is bound as the same toggle, which is what the hub's band advertises (`o expand` / `o collapse`). Blocks rendered as text carry an `o/ctrl+o for full` hint and answer both keys.

By default, foreground and background agents each stream their full conversation to a per-subagent transcript — a JSON-lines file at `<os-tmpdir>/pi-subagents-<uid>/<cwd>/<session>/tasks/<agent-id>.output` (owner-only `0700`, cleared on reboot). Set `output_transcript: false` on a custom agent to write no transcript path or file for it, or set `outputTranscript: false` in `subagents.json` to make transcripts opt-in for the whole project (frontmatter overrides the project default). This governs **only** the transcript: it is independent of `persist_session` (the pi session on disk), and it does not affect `isolation: worktree` (which commits the agent's work to a git branch) or `memory:` (durable files) — set those accordingly if the goal is to keep a run off disk entirely. Background agent completion notifications render as styled boxes:

```
✓ Find auth files completed
  ↻3 · 3 tool uses · 12.4k token · 4s
  ⎿  Found 5 files related to authentication...
  transcript: /tmp/pi-subagents-501/home-user-project/sess-1/tasks/agent-abc123.output
```

Group completions render each agent as a separate block. The LLM receives structured `<task-notification>` XML for parsing, while the user sees the themed visual.

## Default Agent Types

| Type | Tools | Model | Prompt Mode | Description |
|------|-------|-------|-------------|-------------|
| `general-purpose` | all 7 | settings default → inherit | `append` (parent twin) | Inherits the parent's system prompt — same rules, CLAUDE.md, project conventions. Its skills, cwd and extension sections are left out |
| `Explore` | read, bash, grep, find, ls | inherit | `replace` (standalone) | Fast codebase exploration (read-only). No AGENTS.md / CLAUDE.md |
| `Plan` | read, bash, grep, find, ls | inherit | `replace` (standalone) | Software architect for implementation planning (read-only). No AGENTS.md / CLAUDE.md |

The `general-purpose` agent is a **parent twin** — it receives the parent's system prompt plus a sub-agent context bridge, so it follows the same rules the parent does. The parent's skill list, model, cwd and extension sections are left out: the subagent's own session adds them for itself, so its skills follow its `skills` setting. When it can [delegate](#nested-subagents), it also gets Claude Code's closing line telling it not to hand its whole assignment to a single child. Explore and Plan use standalone prompts tailored to their read-only roles and, as in Claude Code, run without your AGENTS.md / CLAUDE.md files (`no_context_files: true`).

Default agents can be **ejected** (`/agents` → select agent → Eject) to export them as `.md` files for customization, **overridden** by creating a `.md` file with the same name (e.g. `.pi/agents/general-purpose.md`), or **disabled** per-project with `enabled: false` frontmatter. To run Explore on a cheaper model, eject it and add `model:` (e.g. `model: anthropic/claude-haiku-4-5`); a pinned model resolves through any provider with a key, not just the session's.

## Custom Agents

Define custom agent types by creating `.md` files. The frontmatter `name:` is the `subagent_type` and dispatch identity, falling back to the filename when absent; `display_name` only changes the UI label. Claiming a default agent's name overrides it.

Agents are discovered from four locations (higher priority wins):

| Priority | Location | Scope |
|----------|----------|-------|
| 1 (highest) | `.pi/agents/<name>.md` | Project — pi's config dir; authoritative, and where `/agents` writes |
| 2 | `.agents/agents/<name>.md` | Project — the shared cross-tool `.agents` workspace (same convention as `.agents/skills/`) |
| 3 | `$PI_CODING_AGENT_DIR/agents/<name>.md` (default `~/.pi/agent/agents/<name>.md`) | Global — available everywhere |
| 4 (lowest) | Paths declared by an installed pi package | Package — see [Shipping agents in a pi package](#shipping-agents-in-a-pi-package) |

Project-level agents override global ones with the same name, so you can customize a global agent for a specific project. If both project locations define the same name, **`.pi/agents/` wins** — `.pi` stays the project authority; `.agents/agents/` is an additional read location for projects that keep their agent assets in the `.agents` workspace. The global location follows the upstream `PI_CODING_AGENT_DIR` env var — set it, or start pi with `--agent-dir <dir>` (pi 1.7.0's command-line form of the same variable), to relocate all pi-coding-agent state (agents, skills, settings) to a custom directory. Subagent sessions read the same directory. An agent's name is its frontmatter `name:`, falling back to the filename, so two files can now claim the same one — the later load wins, and the warning below names the file that took over.

An unreadable or unparseable agent file is skipped, not fatal — a warning names the file and the error. If it was overriding a same-named agent, a second line names the file that loads instead. Set `strictAgentFiles: true` in `subagents.json` (or `/agents → Settings → Strict agent files`) to fail startup on a broken file instead; mid-session reloads still only warn.

### Example: `.pi/agents/auditor.md`

```markdown
---
color: red
description: Security Code Reviewer
tools: read, grep, find, bash
model: anthropic/claude-opus-4-6
thinking: high
max_turns: 30
---

You are a security auditor. Review code for vulnerabilities including:
- Injection flaws (SQL, command, XSS)
- Authentication and authorization issues
- Sensitive data exposure
- Insecure configurations

Report findings with file paths, line numbers, severity, and remediation advice.
```

Then spawn it like any built-in type:

```
Agent({ subagent_type: "auditor", prompt: "Review the auth module", description: "Security audit" })
```

### Frontmatter Fields

All fields are optional — sensible defaults for everything.

| Field | Default | Description |
|-------|---------|-------------|
| `description` | the agent's name | Agent description shown in tool listings |
| `name` | filename | **The agent's type** — what `subagent_type` and `@handle` address. Claude Code's rule: the filename doesn't have to match, so `blubb.md` with `name: code-review` dispatches as `code-review`. Omit it and the filename is used. Any value works except one containing `:`, which Claude Code reserves for plugin-scoped identifiers — such a file is skipped with a warning. Two files may declare the same name; the later load wins, as a filename clash always did |
| `display_name` | the type | Label shown in the UI (widget, agent list, badges) when an instance has no `name` alias or handle — cosmetic only, and independent of `name`. Claude Code has no equivalent; a file that sets only `name` badges as its type, unchanged |
| `color` | — | Background color for the agent name badge in the Agent tool header, widget, FleetView, and conversation viewer. Supports Claude Code's `red`, `blue`, `green`, `yellow`, `purple`, `orange`, `pink`, `cyan` (the values its own default theme uses); quoted six-digit hex such as `"#8B5CF6"`; and Agency Agents aliases (`amber`, `teal`, `indigo`, `gold`, `neon-green`, `neon-cyan`, `metallic-blue`, `violet`, `rose`, `lime`, `gray`/`grey`, `fuchsia`, `slate`, `navy`). Badge text is black or white, whichever clears 4.5:1 against the rendered background — Claude Code uses one inverse color for every badge. Invalid values render no badge and preserve each surface's existing theme foreground |
| `tools` | all 7 | Which tools the agent can call. Built-in names (`read, grep, …`, or Claude Code's `Read, Glob, …`), `*` / `all` (all built-ins), `none`, `ext:<extension>` / `ext:<extension>/<tool>` selectors for extension tools, and bare `mcp__<server>__<tool>` entries for MCP tools. See [Tool & extension scoping](#tool--extension-scoping) below |
| `extensions` | `true` | Which extensions to load for the agent. `true` (all defaults), `false` (none), or an explicit list: `[mcp, "/abs/path.ts", "*"]`. See [Tool & extension scoping](#tool--extension-scoping) below |
| `exclude_extensions` | — | Extension denylist applied after `extensions:` — exclude wins. Plain names only (case-insensitive), no paths or `*`. Useful with `extensions: true` to drop one extension (e.g. `pi-notify`) |
| `skills` | `true` | `true` inherits the parent's skills; `false` inherits none. A comma-separated list preloads **only** those skills into the system prompt and does not inherit the rest (see [Skill Preloading](#skill-preloading) for discovery locations) |
| `memory` | — | Persistent agent memory scope: `project`, `local`, or `user`. Auto-detects read-only agents |
| `disallowed_tools` | — | Comma-separated tools to deny even if extensions provide them. Claude Code's `disallowedTools` key and tool names (`Write`, `Glob`) work too |
| `cache_retention` | — | Prompt-cache retention for this agent's model calls: `none`, `short` (5 min on Anthropic), `long` (1 hour). Outranks the `cacheRetention` setting; `inherit` is the setting's job, so leave the key out to defer
| `isolation` | — | Set to `worktree` to run in an isolated git worktree, or `off` to refuse one even when the caller passes `isolation: "worktree"` (frontmatter is authoritative). Workflow scripts are the exception: as in Claude Code, only their `agent()` option decides. `none`, `no`, and `false` are accepted spellings of `off` |
| `model` | the session's configured default, else the parent's model | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`). Resolved tolerantly (`.`/`-` and a trailing date stamp are interchangeable) and falls back to the same model under another provider if the named one doesn't have it. Precedence: this pin → the subagent session's own pi settings default (`defaultProvider`/`defaultModel`) → the spawning session's model |
| `thinking` | inherit | off, minimal, low, medium, high, xhigh, max — actual availability depends on your pi version and model; pi clamps unsupported levels down |
| `max_turns` | unlimited | Max agentic turns before graceful shutdown. `0` or omit for unlimited |
| `persist_session` | `subagents.json` `rememberAgents` (default `true`) | Persist this subagent as a normal pi session instead of keeping the session in memory only; overrides the `rememberAgents` project default in both directions. It is saved where [`sessionLayout`](#persistent-settings) says: by default in a folder named after the spawning session, out of `/resume` and `pi --continue`. The subagent's `.output` transcript is still written either way unless `output_transcript: false` |
| `output_transcript` | `true` (or `subagents.json` `outputTranscript`) | Write this subagent's `.output` transcript; when set, overrides the `subagents.json` `outputTranscript` default. Set `false` to write no transcript file or path. Governs only the transcript — independent of `persist_session`, `isolation: worktree`, and `memory:` |
| `session_dir` | pi default | Optional session directory when `persist_session: true`; omitted follows [`sessionLayout`](#persistent-settings). When set, every session of this agent goes directly into this directory, with no per-parent folder; relative paths resolve from the agent cwd |
| `allowed_subagents` | none | Opt in to scoped nested `Agent`, `get_subagent_result`, and `steer_subagent` tools. Omitted / empty / `none` / `false` = no nesting; `all` (or `"*"` / `true`) = any enabled agent; comma-separated list = only those agent types. `ask_parent`/`answer_subagent` do not need this — every non-isolated subagent gets them at any depth |
| `prompt_mode` | `replace` | `replace`: body is the full system prompt, followed by your global and project AGENTS.md / CLAUDE.md files, as a Claude Code subagent gets CLAUDE.md (see `no_context_files`). `append`: body appended to parent's prompt minus its skills, model, cwd and extension sections (agent acts as a "parent twin" — inherits parent's AGENTS.md / CLAUDE.md through it) |
| `no_context_files` | `false` | Run a `replace`-mode agent without the context files, like pi's `--no-context-files` for this one agent. Without it, the agent gets the global and project `AGENTS.md` / `CLAUDE.md` files your main session loaded — also when the agent works in a worktree or another `cwd`, or is nested. Before the main session's first prompt (a `--subagents-workflow-file` run), they are the files pi finds from the main session's directory. Claude Code's `omitClaudeMd` key works too. `Explore` and `Plan` set it. Starting pi with `--no-context-files` (`-nc`) turns them off for every subagent. No effect on an `append` agent: it already has whatever the parent prompt it inherits contains |
| `inherit_context` | `false` | Fork parent conversation into agent |
| `run_in_background` | — | Pin this agent to background (`true`) or foreground (`false`). Omit to follow `backgroundByDefault` |
| `isolated` | `false` | Hermetic specialist mode: forces `extensions: false` + `skills: false` + drops `ext:` selectors. Only built-in tools. Context files are unaffected (see `no_context_files`). Distinct from `isolation: worktree` (filesystem) |
| `enabled` | `true` | Set to `false` to disable an agent (useful for hiding a default agent per-project) |

Frontmatter is authoritative. If an agent file sets `model`, `thinking`, `max_turns`, `inherit_context`, `run_in_background`, `isolated`, or `isolation`, those values are locked for that agent. `Agent` tool parameters only fill fields the agent config leaves unspecified. Other spawn paths differ per field:

- `isolated` holds on every spawn path, including `@handle` mentions, workflows and [cross-extension RPC](https://github.com/tintinweb/pi-subagents/blob/master/docs/rpc.md).
- `isolation` holds on every path except workflows: as in Claude Code, only the script's `agent()` option decides there.
- `inherit_context` holds wherever you start the agent from this session: `Agent` tool and nested spawns, and `@handle` mentions in either mode. Spawns another caller starts are its caller's to decide, as in Claude Code, where only a fork inherits the conversation: workflow children and scheduled runs never inherit, and an RPC caller opts in with `inheritContext`.

**Forgiving `model:` resolution.** A `model:` pin is matched against pi's model registry tolerantly, so cosmetic id variations don't silently drop the agent back to the parent's model: `.` and `-` are treated as equivalent in version numbers (`claude-haiku-4.5` ≡ `claude-haiku-4-5`), a trailing `-YYYYMMDD` date stamp is optional (`anthropic/claude-haiku-4-5-20251001` matches an undated registry id and vice-versa), and a `provider/modelId` whose named provider doesn't carry that model retries the bare id against every provider. Precedence is **exact → fuzzy under the named provider → same model under any provider → unavailable**, so an exact match always wins and dated snapshots aren't conflated. If nothing resolves, the pin can't run and the agent inherits the parent model — `/agents → Agent types` flags this case as `(unavailable, fallback: inherit)` and shows the resolved target `(→ provider/id)` when resolution lands on a different provider or version than configured. (This is distinct from [Model Scope](#model-scope) enforcement, which matches the `enabledModels` allowlist by *exact* entry.)

### Nested subagents

Nested delegation is default-off for custom agents. The built-in `general-purpose` agent delegates out of the box, matching Claude Code: it already has every tool, so a child can do nothing it could not. It does not delegate as a workflow `agent()`, where the script does the fanning out — Claude Code's workflow agents have no `Agent` tool either. `Explore` and `Plan` never delegate. For custom agents, set `allowed_subagents` only on a non-isolated agent that owns a real fan-out responsibility:

```yaml
---
tools: read, grep, find
extensions: false
allowed_subagents: support-file-finder, support-callsite-tracer   # or `all`
---
```

**The allowlist is a privilege boundary, not just a routing hint.** A child runs with *its own* `tools:`, `extensions:`, and `isolated:` — the parent's restrictions are not inherited — so delegation grants the parent the union of what the listed agents can do. The read-only agent above can write and run commands through any listed agent that can, and `all` reaches every enabled agent including `general-purpose`. Choose the list as carefully as you would choose `tools:` itself; that is the main reason this is default-off for custom agents.

The nested `Agent` tool lists the allowed agent types with their descriptions and tools, as the main session's does, and follows [`toolDescriptionMode`](#persistent-settings) `"compact"`.

`allowed_subagents` is runtime-enforced. A comma-separated list restricts nesting to those types; `all` (or `"*"` / `true`, matching how `extensions:` and `skills:` take booleans) allows any enabled agent; omitted, empty, `none`, or `false` means no nested tools are injected at all. Unknown, disabled, and out-of-list types are rejected rather than falling back — regardless of the project's [fallback agent](#persistent-settings) setting, so a configured fallback can never hand a nested caller an agent outside its allowlist — and a nested `model:` is validated against [Model Scope](#model-scope) exactly like a top-level spawn. Result, resume, steering, and question-answering operations are ownership-scoped, so a parent can control only its own children. Resuming a child whose record is gone — after a reload, or once the parent itself was reopened from disk — reopens the child's saved conversation when it has one (its agent sets `persist_session`): a session file beside the parent's that names the parent's session as its parent. The reference must be the child's full 17-character id, and the child takes that id back, so the parent's transcript keeps naming it. Nested records remain internal to that parent and do not appear in top-level tools or lifecycle events — though in this fork they are visible and manageable within the Agent Hub with tree hierarchy and scope drill-down. When a nested child runs with `run_in_background: true`, its parent receives a `<task-notification>` steering message on completion (just as the main session does), and a cleanly idle parent waits for its active background children to report back rather than stopping them early; if a parent fails, is stopped, or hits its turn limit, its running nested children are stopped with it. They do write their own `.output` transcript (subject to the same `output_transcript` gate), filed under the root session's directory alongside their ancestors', so a nested run can still be inspected after the fact. Their token usage is folded into every ancestor's totals up to the top-level agent (lifecycle events, completion notifications, `/agents`), so nested spend stays attributable at any depth even though the children themselves stay hidden from outer tools. A nested result that ends `stopped`, `aborted`, or `steered` is labelled as partial, the same guarantee top-level results carry.

`maxSubagentDepth` (default `2`) is the deepest level an agent may run at, counted from the main session (0). An agent can spawn only while its own depth is below it:

| `maxSubagentDepth` | Main → subagent (1) | Subagent → child (2) | Child → grandchild (3) |
|---|---|---|---|
| `0` or `1` | yes | no | no |
| `2` (default) | yes | yes | no |
| `3` (Claude Code's default) | yes | yes | yes |

**`0` or `1` turns nested subagents off everywhere, even for agents that set `allowed_subagents`** (including the built-in `general-purpose`). No agent gets nested tools or the re-delegation line, so no prompt carries any nesting text; top-level spawns from the main session are unaffected. Set it in `subagents.json` or `/agents → Settings → Nested depth`. An agent already at the cap gets no delegation tools at all — not even `get_subagent_result`, since it can never own a child — but it keeps `ask_parent` and `answer_subagent`: asking needs an owner, not headroom. A child delegates again only if its own agent allows it (`general-purpose` does); isolated agents receive none of these tools.

**Asking the parent (`ask_parent` / `answer_subagent`).** Every non-isolated subagent — at any depth, with or without an allowlist — can ask its owner when it hits a genuine ambiguity instead of guessing: `ask_parent` records the question — with the assumption the child will proceed on — and delivers it to the nearest ancestor that can actually take a turn (a blocked ancestor is skipped; the chain ends at the main session, which answers with its own `answer_subagent`). The child never blocks: it continues on its stated assumption, and the answer arrives mid-run as a steering message. If no answer lands before the run ends, the question rides the result as a `[QUESTION for you]` footer — resume the child with the answer if it matters. Asking again supersedes the earlier question; the main session sees the same protocol from its own side via `answer_subagent`, which answers any of its background children. Questions are stripped of their answer path honestly: an error or aborted run drops its open questions rather than dangling them, and `disallowedTools: ["ask_parent"]` removes the tool for agents that should resolve things themselves.

Nested children occupy no slot in either queueing pool — their parent already holds one, and queueing them behind it would deadlock a parent waiting on its own child. They do count toward the [nested limit](#concurrency) `maxConcurrentNested` (default `10`), which bounds how *wide* nesting goes: a nested spawn over it is refused, not queued, and the parent gets a tool error telling it to do the work itself. The depth cap bounds how *deep*.

Because a subagent session never activates this extension (that is what keeps a child from building a second agent manager, and it is why nested tools are injected directly instead), a subagent also gets none of the extension's other surfaces: no `/agents` command, no cross-extension RPC handlers, no `subagents:ready` event.

### Tool & extension scoping

`extensions:` decides **which extensions load**, `tools:` decides **which tools surface to the LLM**. They compose:

```yaml
# Default (both omitted): all extensions load, all 7 built-ins surface

tools: read, grep, find           # narrow to listed built-ins; extensions still load
tools: "*"                        # all 7 built-ins (alias: `all`)
tools: none                       # zero built-ins (alias: `""`)
tools: "*, ext:mcp/search"        # built-ins plus one extension tool
tools: Read, Grep, Glob           # Claude Code names: read, grep, find
tools: "read, mcp__radius__*"     # read plus the radius MCP server's tools

extensions: false                 # no extensions load
extensions: [mcp]                 # only mcp loads
extensions: [builtin:mcp, builtin:codemode]  # pi's built-in MCP + codemode
extensions: ["*", "/abs/foo.ts"]  # all defaults plus one path-loaded extension

exclude_extensions: pi-notify     # everything except pi-notify (with extensions: true)
exclude_extensions: builtin:mcp   # everything except pi's built-in MCP

# Specialist: load one extension, expose only one of its tools, keep built-ins
extensions: [mcp]
tools: "*, ext:mcp/search"

isolated: true                    # hermetic: built-ins only, no extensions/skills/context
```

A few rules the examples don't make obvious:

- `extensions:` is the sole loading authority. `ext:foo` in `tools:` narrows what surfaces; it can't load `foo` on its own. Mismatches fire `extension-error:…` warnings.
- Any `ext:` entry flips extension tools to an explicit allowlist — unnamed extensions still load (handlers fire) but expose no tools. So `tools: "*, ext:mcp/search"` exposes only `search` from `mcp`, nothing from any other extension.
- Extension names match case-insensitively (`[Mcp]` = `[mcp]`); tool names in `ext:foo/bar` stay case-sensitive.
- Claude Code agent files work as written. Built-in names match case-insensitively (`Read` = `read`), `Glob` means `find` and `MultiEdit` means `edit`; Claude Code tools pi lacks (`WebFetch`, `Task`) fire a `tools-error:…` warning. `disallowedTools` is read as `disallowed_tools`, and each entry denies both the name as written and the built-in it maps to.
- Bare `mcp__<server>__<tool>` entries (exact, or `*` patterns like `mcp__radius__*`; a server-level `mcp__radius` means the whole server, as in Claude Code) narrow MCP tools as pi's `--tools` does: only matching MCP tools stay, from whichever extension serves them, and every other extension tool follows the rules above. The `codemode` and `tool_search` bridges that reach MCP tools stay in scope automatically, even under an `ext:` allowlist. With `extensions: false` or `isolated: true` nothing can serve them, and a `tools-error:…` warning says so.
- pi's built-in extensions (`builtin:mcp`, `builtin:codemode`, `builtin:tool-search`) load in subagents as they do in the main session, so with `extensions: true` **every subagent starts its own set of `mcp.json` servers**, which stay up until the subagent's session is disposed (on quit, or ~10 minutes after it finishes and its result has been read). Address them by the full `builtin:` name — bare `[mcp]` matches a third-party extension named `mcp`, not the built-in — and narrow their tools with `ext:builtin:mcp/<tool>`. MCP tools are reached through codemode (or `tool_search` for `deferred` servers), so an `ext:` allowlist must name that bridge too, as pi's `--tools read,codemode,'mcp__*'` does: `tools: "read, ext:builtin:codemode, ext:builtin:mcp/mcp__radius__search"`. When the agent names bare `mcp__` entries instead, both bridges are re-admitted automatically and the `ext:` selectors are unnecessary: `tools: "read, mcp__radius__search"`. Opt out per agent with `exclude_extensions: builtin:mcp`, or everywhere with `-builtin:mcp` in pi's `extensions` setting; starting pi with `--no-mcp` keeps MCP out of subagents too, and `--no-extensions` keeps all three built-ins out. MCP tools stay undeclared until codemode or `tool_search` reaches them, as in the main session, and a codemode script can only call tools inside the agent's scope. Out-of-scope tools are blocked but can still appear in codemode's `searchTools()` and `tool_search` results.
- Subagents inherit the parent session's **project trust**: in a project you did not trust, a subagent loads none of its `.pi` extensions or settings and never starts the servers in its `.pi/mcp.json`. A subagent spawned into another directory (RPC `cwd`) treats that directory as untrusted.
- Extensions that register tools **lazily** work too. MCP-backed extensions typically can't enumerate their tools until their servers connect, so they register from `session_start` or `before_agent_start` rather than at load. Subagent scoping is re-derived as tools appear, so these surface normally — including under `ext:` selectors, which keep narrowing correctly no matter when a tool shows up.
- pi's built-in `codemode`, `tool-search` and `mcp` extensions load in subagents as they do in the main session (pi names them `builtin:<name>`, but the bare name matches). `extensions: false` and `isolated` leave them out. Each subagent connects its own MCP servers, which close with its session. Subagents follow the main session's project trust: in an untrusted project they skip its `.pi/` extensions, packages, skills and `.pi/mcp.json`. Scoping limits which tools a subagent may use, but doesn't switch on tools pi keeps off: `codemode` and `tool_search` stay inactive until a configured MCP server needs them, and MCP tools keep their `mcp.json` exposure. Naming a tool with `ext:mcp/<tool>` activates it.
- Extensions bound into a subagent see **both ends** of that session's lifecycle: `session_start` when the agent starts, `session_shutdown` (reason `quit`) when its session is disposed — on quit, and when its record is evicted, ~10 minutes after it finishes and once its result has been read. Release per-session resources there; anything left armed outlives the session it belongs to. Handlers are given three seconds on quit, after which teardown proceeds regardless.
- An installed **package** extension matches by its package short name (`@scope/pi-subagents` → `[pi-subagents]`), in addition to its path-derived name (a package whose entry is `src/index.ts` also answers to `[src]`). Prefer the package name — the path-derived one is incidental.
- Plain `tools:` typos fail loudly: `tools: reed, grep` fires `tools-error:…` instead of silently producing an under-tooled agent.
- An agent whose `tools:` resolve to nothing is refused, as in Claude Code: an entry is unknown (or an `ext:` names an extension that did not load), no built-in survives `disallowed_tools`, and no extension could add a tool. That is mostly `extensions: false` or `isolated: true` with only unknown names (`tools: WebFetch`). With extensions loading the agent still starts, since their tools register after spawn. A resumed session is exempt — reopening a conversation must not fail because its file changed since.
- `exclude_extensions:` wins over `extensions:` and over `ext:` selectors — an excluded extension never loads and a `tools: ext:` entry can't pull it back. Plain names only (no paths, no `*`); a name matching nothing fires an `extension-error:…` warning.
- `exclude_extensions:` is **not a sandbox**: excluded extensions' factory code still executes once during loading. Exclusion suppresses their tools and their bound lifecycle hooks (`pi.on` handlers like `session_start` only fire for extensions bound to the session), but not other load-time side effects — a factory that subscribes directly to the shared `pi.events` bus stays live. Don't rely on it to contain an untrusted extension.
- Array and string forms are equivalent: `[a, b]` == `"a, b"`.

**How an agent's scope is advertised.** The Agent tool description lists every available agent with a `(Tools: …)` suffix, and that suffix is what the orchestrator reads when deciding where to route work. It describes **built-in scope plus any bare `mcp__` entries** — other extension tools are resolved when the agent runs (extensions may register lazily, see above), so they can't be enumerated when the description is built:

| `tools:` | suffix |
|---|---|
| omitted, `*`, or `all` | `*` |
| a list of built-ins | that list, e.g. `read, grep` |
| a list of built-ins plus `mcp__` entries | both, e.g. `read, mcp__radius__*` |
| `none` with `isolated: true` or `extensions: false` | `none` |
| `none`, or only `ext:` entries, with extensions loading | `no built-ins, extension tools only` |
| only `mcp__` entries, with extensions loading | those entries, e.g. `mcp__radius__*` |

The `none` rows are separate because zero built-ins is not zero tools: `tools: none` alongside `extensions:` still surfaces every extension tool, so calling it `none` would understate what the agent can do. Note `*` doesn't enumerate extension tools either — an agent with `tools: "*, ext:mcp/search"` advertises `*`, and one with `tools: "*, mcp__radius__*"` advertises `*, mcp__radius__*`.

### Shipping agents in a pi package

A pi package can ship subagents the same way it ships skills, so a reusable agent travels with the package that needs it instead of being copied into every project's `.pi/agents/` ([#109](https://github.com/tintinweb/pi-subagents/issues/109)). Declare the paths in the package's `package.json`:

```json
{
  "name": "my-subagents",
  "keywords": ["pi-package"],
  "pi": {
    "subagents": {
      "agents": ["./agents"],
      "workflows": ["./workflows"]
    }
  }
}
```

Users get the agents by installing the package with pi — no copy step:

```bash
pi install npm:my-subagents      # or git:…, or a local path; -l for project scope
```

Four rules define the feature:

- **Declaration is required.** Pi falls back to convention directories (`skills/`, `prompts/`, …) for a package with no `pi` key at all; this extension never does. A package carrying an `agents/` folder for some other tool contributes nothing until it names it — the author's half of the agreement, where installing is yours.
- **Only pi's own packages count.** Discovery reads `packages[]` from pi's `settings.json`, global and project, through pi's package manager. `node_modules` is never scanned, and a package listed only by an untrusted project stays invisible until you trust it.
- **Package agents rank last.** Any `.pi/agents/`, `.agents/agents/` or global file of the same name wins, so a package can offer a `reviewer` but never take the name away from you. Same tier pi gives package-provided skills, and Claude Code plugin agents.
- **They are read-only in `/agents`,** badged `▪`, offering *Eject* (an editable copy that shadows the original) and *Disable* (an `enabled: false` stub that does the same).

`packageAgents` and `packageWorkflows` in [`subagents.json`](#persistent-settings) default to `true`; set either to `false` or to a list of package names to narrow it. Installing a package is already the trust decision — pi runs that package's `extensions/` and puts its `skills/` in the system prompt with no further prompt, so a declared `.md` agent is strictly less privileged than what it already runs.

**Full guide:** [`docs/packages.md`](https://github.com/tintinweb/pi-subagents/blob/master/docs/packages.md) — manifest syntax and the four accepted spellings, `!` exclusions, the development loop, naming, precedence, and troubleshooting.

## Tools
### `Agent`

Launch a sub-agent.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `prompt` | string | yes | The task for the agent |
| `description` | string | yes | Short 3-5 word summary (shown in UI) |
| `name` | string | no | Memorable name for this agent (e.g. `auth-audit`). If omitted, a Docker-style name (e.g. `bold-curie`) is automatically generated and returned. Addressable as `@name` and accepted by `steer_subagent`, `get_subagent_result`, or `resume`. Additive — the type-derived handle is still assigned. Shown in the rosters instead of the type's display name |
| `subagent_type` | string | yes | Agent type (built-in or custom) |
| `model` | string | no | Model — `provider/modelId` or fuzzy name (`"haiku"`, `"sonnet"`). Resolved tolerantly (`.`/`-` and a trailing date stamp interchangeable) with provider fallback |
| `thinking` | string | no | Thinking level: off, minimal, low, medium, high, xhigh, max (availability depends on pi version and model) |
| `max_turns` | number | no | Max agentic turns. Omit for unlimited (default) |
| `run_in_background` | boolean | no | Defaults to `true`; `false` blocks and returns the result inline, until [`ctrl+b`](#sending-a-foreground-agent-to-the-background) hands it to the background |
| `resume` | string | no | Agent id, name (e.g. `bold-curie`), or type handle (`explore`) to resume a previous session. The resumed run gets a fresh `max_turns` budget. Works after the agent's record is evicted (about ten minutes after it finishes, once its result was read), lost to a reload, or for a background agent that was still running when pi crashed, quit, reloaded or switched sessions — the next session reports such an agent to the model once, with your next message. In each case the agent is reopened from its saved session under the same id, on the model and thinking level it last ran with (the type's current pin is the fallback when the saved session records neither; tools, system prompt and turn caps still follow the type's current definition) and never in a new worktree. Refused, with the reason, when the session was never saved, its file is gone, or it ran in a worktree that held changes (the worktree was removed when the agent finished, and its changes are on the branch named in the result) |
| `isolated` | boolean | no | No extension/MCP tools |
| `isolation` | `"off"` \| `"worktree"` | no | `worktree` runs in an isolated git worktree; `off` (the default) does not. Absent from the schema entirely when `worktreeIsolation: false` |
| `inherit_context` | boolean | no | Fork parent conversation into agent |
| `schedule` | string | no | Fire later instead of now: 6-field cron, interval (`"5m"`), or one-shot (`"+10m"` / ISO). Background only; incompatible with `inherit_context` and `resume` — see [Scheduling](#scheduling) |

### `SubagentWorkflow`

Run a deterministic script that orchestrates many subagents. Returns a task id immediately; the run continues in the background and notifies on completion.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `script` | string | no | The workflow source. Must begin with `export const meta = { name, description }` |
| `scriptPath` | string | no | Path to a script file. Takes precedence over `script` and `name` |
| `name` | string | no | A saved workflow — `<name>.js` in `.pi/workflows/`, `.agents/workflows/` or `<agent dir>/workflows/`, carrying an `export const meta` declaration |
| `args` | any | no | Passed through to the script as the `args` global, verbatim |
| `resumeFromRunId` | string | no | Replay an earlier run in this session — successful calls match by structural position until the first missing, changed or failed call; all later calls run live. The run id survives `/reload` and a restart (its journal is still on disk; if the journal is gone the resume runs every agent live) |
| `title` / `description` | string | no | Accepted and ignored, as in Claude Code — a workflow is named by its `meta` block |

At least one of `script` / `scriptPath` / `name` is required; `scriptPath` wins over `script`, which wins over `name`. Each invocation's script is persisted to the session directory and its path returned, so iterating means editing that file and re-running rather than resending the source. A saved workflow reports its own file instead, so the same loop works on it — project `.pi/workflows/` shadows a same-named global one. Those directories are ordinary folders that may hold other scripts, so only files carrying the `export const meta = { name, description }` declaration are listed or resolved; naming anything else reports that it is not a workflow rather than running it. The check is a regex over the source — nothing in the file is executed to make it, and even a real parse evaluates only the `meta` object literal, in an empty `node:vm` context with a 100ms bound.

```js
export const meta = {
  name: 'auth-audit',
  description: 'Find routes missing auth checks, then verify each finding',
  phases: [{ title: 'Scan' }, { title: 'Audit' }],
}

phase('Scan')
const listing = await agent('List every route file under src/routes/. One path per line.')
const files = listing.split('\n').map(s => s.trim()).filter(Boolean)
log('auditing ' + files.length + ' files')

phase('Audit')
return await pipeline(
  files,
  file => agent(`Audit ${file} for missing auth checks.`, { label: `audit:${file}` }),
  (found, file) => agent(`Try to REFUTE this finding about ${file}: ${found}`, { label: `verify:${file}` }),
)
```

Concurrency is capped at `max(1, min(16, cpus - 2))` — the run's own limit, independent of the session's `maxConcurrent` pool, which its agents do not enter. There are 1000 agents per run and 4096 items per `parallel`/`pipeline` call.

A failed `agent()` still resolves to `null`. `agentError(label)` returns the bounded reason for that label in the current run — provider error, schema miss, gate verdict or a skip — and the same reason is saved on the journal entry's `error` field, so a retry loop can react to what happened instead of guessing. See [`docs/workflows.md`](docs/workflows.md#agenterrorlabel).

**Full guide:** [`docs/workflows.md`](https://github.com/tintinweb/pi-subagents/blob/master/docs/workflows.md) — how the model writes the script for you, how to edit and re-run it, how to save one as a reusable named workflow, plus the complete `agent()` option reference, recipes and troubleshooting.

### `get_subagent_result`

Check status and retrieve results from a background agent.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `agent_id` | string | yes | Agent name (e.g. `bold-curie`) or ID to check. Also accepts type handles like `@explore` |
| `wait` | boolean | no | Wait for completion |
| `verbose` | boolean | no | Include full conversation log |

Cancelling a `wait: true` call (for example, with `Esc`) stops only the wait. The background agent keeps running, and its completion notification still arrives normally.

A finished agent's result stays retrievable after its in-memory record is cleaned up (about ten minutes after it finishes) or lost to a reload: the final record is saved in the session as a `subagents:record` entry, and `get_subagent_result` answers from it by id or by handle, without the stats or the conversation (`verbose`). That answer states when the run finished and how long ago, since the entry lasts as long as the session and a days-old result would otherwise read as current. A saved record still marked `running` or `queued` with no live agent behind it is an agent the previous session lost, and reads as `stopped` by the session ending. The tool result's `details` carry `agentId` and `status` for hosts that track agents from tool results.

### `steer_subagent`

Send a steering message to a running agent. The message interrupts after the current tool execution.

The main agent can also steer a workflow child using `workflow_id` with the run ID returned by `SubagentWorkflow` and `agent_id` with the child's script `label`. Duplicate labels are rejected with matching child IDs; use one exact child agent ID without `workflow_id` to select it. Workflow children do not have `@handle` names. Steering does not collect their results or replace the workflow's waiting `agent()` call. Nested children remain under their parent's control.

```json
{"workflow_id": "wf_example", "agent_id": "review:security", "message": "Also check token expiry."}
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `agent_id` | string | yes | Agent name (e.g. `bold-curie`) or ID to steer (must be currently running). Also accepts type handles like `@explore`. With `workflow_id`, use the child's exact script label |
| `workflow_id` | string | no | Workflow run ID returned by `SubagentWorkflow`; scopes `agent_id` to a script label |
| `message` | string | yes | Message to inject into agent conversation |

### `answer_subagent`

Answer a question a background agent asked via `ask_parent` — see [nested subagents](#nested-subagents). The answer is delivered to the (still running) agent as a steering message; an agent that already finished carries the question on its result instead, so resuming it with the answer is the move.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `agent_id` | string | yes | The asking agent's ID, from the question card |
| `question_id` | string | no | Which question to answer; defaults to the agent's oldest open question |
| `answer` | string | yes | The decision or fact the agent asked for |

## Commands

| Command | Description |
|---------|-------------|
| `/agents` | Interactive agent management menu — agent types, running agents, scheduled jobs, workflow runs, settings |
| `/agents tool on\|off` | Withhold the `Agent` tool from the model for this session (or give it back) — `/agents tool on` restores it only if the switch took it; applies immediately and is remembered across resume/reload. Same effect as the `agentToolExposure` setting, scoped to this session |
| `/pause` | Park the agentic execution, active top-level agents (with the nested children they own — foreground ones gate with their parent and take no manifest row, since the parent's parked call is their recovery: in session the child continues its own transcript, after a restart the parent's healed call runs it again from scratch), and running workflows, writing one manifest row per agent, nested child, or workflow — its session file, a respawn recipe, or the workflow script and journal — safe to quit right after; `/continue` brings them back, even in a fresh process (a session-less agent is re-run from its original prompt without earlier transcript; a paused parent's nested children are revived under its new id; a workflow is relaunched with journal replay). Parked agents hand their concurrency slots back, so nothing waits behind them while you are stopped. While the main model streams, `/pause` arms the main-turn park and pauses the agent tree immediately — each agent gates at its own next boundary, and the manifest is written at once, so quitting mid-arm is as safe as quitting after the main-turn park — while the main turn's park lands the moment the turn reaches its next boundary: before the next unstarted tool call (pending calls stay pending; one already running finishes and its output is cached), or before the next model request. A second `/pause` cancels the arming and resumes what it parked; `/continue` while armed disarms and resumes the tree. A running workflow still parks at the turn's boundary. No argument — for one agent use `/agents pause [handle]` |
| `/continue` | Reopen what `/pause` parked — with no prompt of any kind: the main turn resumes at its boundary (pending tool calls execute, the next request is the transcript as it stands), live paused agents and workflows resume in place, re-taking concurrency slots first (a resume whose pool is full waits its turn in the queue rather than oversubscribing); manifest-only agents and parked nested children are revived from their session files after a reload (a child under its revived parent's new id; rows with no session file are re-run from scratch with their original prompt), and workflow runs are relaunched from their journals with unchanged calls replayed. Entries that cannot be revived or re-run — session file deleted, agent type disabled, model gone — stay parked for a later attempt. No argument — for one agent use `/agents resume [handle]` |

`/agents → Workflows` (shown only when [workflows](#persistent-settings) are on) opens the **agent hub** on the selected run's page (**W**) — the same window the roster opens, focused on that run. The inspector window that used to draw this run is retired: one window, one page model, one footer grammar. Every path that opened it lands here — `/agents → Workflows`, `Enter` on a `workflow` row in the fleet list, and the SubagentWorkflow tool's `open` — so the same run cannot look like two different surfaces. With more than one run in the session it asks which, newest first; that picker is a `select`, not a window.

Page **W** puts the run's header block (identity, counters, the current phase) over its phases and its `RUNNING WORKFLOW AGENTS` section — a running agent carries its live turn count, token total (updated when each assistant message ends) and last output line there; the agent list windows in whole rows (a live agent's `↳` tail costs a line), keeps the cursor's row visible, and follows the tail while the cursor sits on a phase so late-scheduled agents scroll in as the run grows; `Enter` descends into the run agent the item cursor addresses (**WA**), whose right pane is that agent's full conversation — the same viewer the roster's conversation pane embeds. `Esc` walks back one level. The footer names every key the page carries:

| Page | Keys |
|------|------|
| **W** | `↑↓` moves the item cursor across phases and agents, `PgUp/PgDn` strides it and `Home`/`End` jump to the ends, `⏎` opens the agent, `l` the run log, `p` pauses/resumes the run, `s` stops it, `Esc` returns to the roster |
| **WA** | `↑↓` switches agents in the left list, `PgUp/PgDn` and `j` scroll the conversation, `o` expands a tool-call, `l` opens the agent's log, `p` pauses/resumes that agent, `Enter` steers, `x` stops it, `s` skips it, `r` retries it, `c` copies its settled result, `Esc` goes back to the run |

The run controls are the retired inspector's, preserved on the pages that own their subjects:

| Key | What it does |
|-----|--------------|
| `p` (W) | Pause / resume the run. Pausing parks it at its next boundary — a not-yet-started tool call or the next model request — instead of aborting it: nothing in flight is killed, pending calls stay pending, and resume reopens the gate with no continuation prompt. Held time is subtracted from the run's elapsed clock |
| `s` (W) | Stop the run. Live runs only — a settled one has nothing left to stop |
| `s` (WA) | Skip the current agent: its `agent()` call returns `null`, exactly as a terminal failure does, and the row renders skipped. Offered while the agent is queued or running inside a live run |
| `r` (WA) | Retry the current agent: the child is stopped and the same call runs again, so the script's `agent()` promise is still the one waiting and gets the new answer. Running agents only — once a call has settled its value is already the script's, and a re-run would have nowhere to put one. The row then reads `attempt 2 · user retry` |

Keys the page cannot currently service are not advertised: no `p pause run` on a settled run, no `s skip`/`r retry` on a finished agent, and none of them when the extension wired no run controls.

Skipping is immediate for a running agent and for one held at a pause; an agent parked behind the concurrency limit takes its skip when it reaches the front of the queue.

### CLI flags

| Flag | Description |
|------|-------------|
| `--subagents-workflow-file=<path>` | Run a workflow script at session start |

Use the `=` form. The bare `--flag value` spelling consumes the next argument, so `pi --subagents-workflow-file review.js "do the thing"` would take the prompt as the flag's value. Composes with headless mode: `pi -p --subagents-workflow-file=review.js "Report the result."` runs the workflow and the turn together, and the model answers with the result. With no prompt, a headless `-p` starts no turn to report into, so the run is stopped at exit with a warning; interactive sessions keep the detached run and its session entry.

The `/agents` command opens an interactive menu:

```
Running agents (2) — 1 running, 1 done     ← only shown when agents exist
Pause active agents (1)                     ← shown only when agents are active
Resume paused agents (1)                    ← shown only when agents are paused
Revive evicted agents (1)                   ← shown only when evicted agents exist
Agent hub (roster)                          ← full-screen roster + activity
Agent types (6)                             ← unified list: defaults + custom
Scheduled jobs (2)                          ← shown when the scheduler is active
Workflows (1)                               ← shown when workflows are enabled
Create new agent                            ← manual wizard or AI-generated
Settings                                    ← every persistent setting, at runtime
```

- **Running agents** — select one to open its live conversation viewer. Nested subagents are listed indented under their parent (`├`/`└`), as in [FleetView](#fleetview), and stay here after they finish. While it's still running, press `Enter` to open the steering composer, then `Enter` again to send a message that redirects the agent (same mechanism as the `steer_subagent` tool; `Esc` or an empty submit returns). On a live foreground run, press `b` to hand the same session and in-flight work to the background without stopping or restarting it — the blocked `Agent` call returns the agent ID and the run notifies on completion like any background agent. Press `x` (then `x` again to confirm) to stop/abort it — including **background** agents, which a global Esc can't unambiguously target (Esc still stops a blocking foreground `Agent` call, but no longer reaches one that has been handed off — `x` here does). A stopped agent reports its partial output flagged as incomplete, not as a completion.
- **Agent types** — unified list with source indicators: `•` (project), `◦` (global), `▪` ([package](docs/packages.md)), `✕` (disabled), explained by a legend naming only the badges actually on screen. Each row shows the agent's model, and the highlighted agent's full description appears below the list — prefixed with the declaring package's name for a `▪` agent, since the badge alone doesn't say *which* package. The model column flags `(unavailable, fallback: inherit)` when a configured model can't be resolved (it would silently inherit the parent model), and shows `(→ provider/id)` when it resolves to a different provider or version than configured. Select an agent to manage it:
  - **Default agents** (no override): Eject (export as `.md`), Disable
  - **Default agents** (ejected/overridden): Edit, Disable, Reset to default, Delete
  - **Custom agents**: Edit, Disable, Delete
  - **Disabled agents**: Enable, Edit, Delete — a disabled *default* that has an override file also offers Reset to default
- **Eject** — writes the embedded default config as a `.md` file to project or personal location, so you can customize it
- **Disable/Enable** — toggle agent availability. Disabled agents stay visible in the list (marked `✕`) and can be re-enabled
- **Create new agent** — choose project/personal location, then manual wizard (step-by-step prompts for name, tools, model, thinking, system prompt) or AI-generated (describe what the agent should do and a sub-agent writes the `.md` file). Any name is allowed, including default agent names (overrides them)
- **Settings** — every [persistent setting](#persistent-settings) at runtime: concurrency (background, foreground, nested), nesting depth, turn limits, fallback agent, join mode, scheduling, workflows, scope models, strict agent files, agent mentions, background-by-default, remember agents, output transcripts, worktree isolation, widget, fleet view, usage/cost/model display, tool description mode

## Graceful Max Turns

Instead of hard-aborting at the turn limit, agents get a graceful shutdown:

1. At `max_turns` — steering message: *"Wrap up immediately — provide your final answer now."*
2. Up to 5 grace turns to finish cleanly
3. Hard abort only after the grace period

A resumed agent gets a fresh budget: `max_turns` is counted from the resume prompt, resolved as for a spawn — the agent file's `max_turns`, else the resume call's, else the limit the agent was spawned with, else the default.

| Status | Meaning | Icon |
|--------|---------|------|
| `completed` | Finished naturally | `✓` green |
| `steered` | Hit limit, wrapped up in time | `✓` yellow |
| `aborted` | Grace period exceeded | `✗` red |
| `stopped` | User-initiated abort | `■` dim |

## Concurrency

There are two independent queueing pools, plus a separate nested limit.

**Background** (`maxConcurrent`, default 10). Excess agents are automatically queued and start as running agents complete. The widget shows queued agents as a collapsed count. Since agents run in the background by default, nearly every spawn takes a slot; the limit was raised from 4 so that ordinary parallel fan-outs don't queue.

**Foreground** (`maxConcurrentForeground`, default `0` = unlimited). Off by default, so nothing changes unless you set it. pi dispatches a message's tool calls through `Promise.all`, so several `Agent` calls with `run_in_background: false` in one message have always started at once — this bounds that. Useful mainly with local models, where parallel agents thrash the prompt cache ([#253](https://github.com/tintinweb/pi-subagents/issues/253)). A queued foreground agent appears in `/agents → Running agents` as `queued` and can be stopped there; its `Agent` call says so while it waits and then returns its result normally.

The two are deliberately **not** one limit. A foreground agent blocks the parent anyway — the parent could have done that work itself without paying a slot — so charging it to the background pool would let a saturated pool starve the main session.

The foreground pool does not cover `resume`: a foreground resume reopens an existing session and never reaches the spawn path, so several blocking resumes in one message can still run at once. A *background* resume does take a background slot and queues behind them like any other background agent.

**Nested** (`maxConcurrentNested`, default `10`, `0` = unlimited). It counts running [nested children](#nested-subagents) across the session, including the children of workflow agents. A nested spawn over it is refused, not queued: the nested `Agent` call returns an error telling the parent to do the work itself. Queueing would deadlock a child behind a parent that waits on it. Top-level agents neither count nor are refused. A nested `resume` counts while it runs but is never refused, as in Claude Code.

Claude Code instead has one limit, `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` (default `20`), which counts every subagent and refuses top-level spawns too. Here top-level spawns queue, and the default 10 background plus 10 nested gives the same 20 at full load. Set all three limits to bound the total.

A [workflow](#subagentworkflow)'s agents are outside all three: a workflow already bounds its own fan-out at `max(1, min(16, cpus - 2))`, and counting its agents twice would let one run fill the session's pool and starve everything else. Nested children a workflow agent spawns through `allowed_subagents` are not workflow children, so they do count toward `maxConcurrentNested`.

Sending a foreground agent to the background moves its slot: it gives up the foreground slot (so a queued blocking `Agent` call can start) and takes a background one. If the background pool is already full it runs above capacity rather than being suspended, and queued background work waits until the count drops back under the limit.

Pausing moves a slot too. A parked agent is not running, so it hands its slot back and the queue behind it drains; the slot sits free for as long as the park lasts — which matters because paused records are exempt from the 10-minute cleanup, so nothing else would ever reclaim it. Resuming re-takes the slot before reopening the gate, and if the pool is full by then the resume is queued: the agent comes back as `queued` (FIFO behind whatever is already waiting) and starts, gate open, when the drain reaches it. Oversubscribing the pool on resume is not an option, and neither is refusing — the park is still resumable, just later.

## Join Strategies

When background agents complete, they notify the main agent. As in Claude Code, a notification reaches a busy parent after its current batch of tool calls, before its next model call — running tools are not interrupted — and everything that finished during that batch arrives as one message. An idle parent gets a turn about 200 ms after a completion, together with anything else that finished in that window. If you interrupt the parent (Esc), what was waiting is kept and delivered once the interrupted turn has stopped, starting a turn — as Claude Code does. The **join mode** decides whether a result waits for its siblings. It applies only to background agents.

| Mode | Behavior |
|------|----------|
| `smart` (default) | No waiting: each result is delivered at the parent's next boundary, as in Claude Code. `async` is accepted as an older name for it. |
| `group` | The background agents spawned in one parent turn report together, in one notification once all of them have finished. Fewer parent turns, at the cost of an early result waiting for the slowest sibling. |

**Timeout behavior (`group`):** a 30-second timeout starts after the first agent of a group completes. If not all agents finish in time, a partial notification is sent with completed results and remaining agents continue with a shorter 15-second re-batch window for stragglers.

**Configuration:**
- Configure join mode in `/agents` → Settings → Join mode

## Model Scope

**Opt-in:** off by default. Enable via `/agents → Settings → Scope models`.

When on, each subagent spawn's effective model is validated against pi's own `enabledModels` list (configured via pi's `/scoped-models` UI). pi-subagents-hub reads that list; it doesn't manage it. Both of pi's settings files are honored: global `~/.pi/agent/settings.json` and project-local `<cwd>/.pi/settings.json`. **Project overrides global** — mirrors pi's `SettingsManager` deep-merge, so a tighter per-project scope (hand-edited into the project settings) is respected.

**Out-of-scope handling depends on source:**

| Model source | Out-of-scope behavior |
|---|---|
| Caller-supplied via `Agent({ model: "..." })` | Hard error returned to the orchestrator, listing allowed models |
| Caller-supplied via cross-extension RPC (`subagents:rpc:spawn`, e.g. pi-tasks `TaskExecute`) | Hard error returned to the calling extension, listing allowed models |
| Pinned in agent frontmatter | Warning toast + the pinned model runs (frontmatter is authoritative) |
| Parent-inherited (neither set) | Warning toast + parent's model runs |

**Design:** `scopeModels` is a guardrail against the orchestrator picking unexpected models at runtime, not a hard policy against user-level config. The "frontmatter is authoritative" guarantee from v0.5.1 still holds for `model:` — caller params can't override frontmatter, and frontmatter pins run even when out of scope (with a visible warning).

**Nested spawns** ([nested subagents](#nested-subagents)) apply the same table against the parent's config root. The hard-error case is identical; the warning cases proceed silently, since a subagent session has no UI to toast to.

**Pattern format:** only exact `provider/modelId` entries are honored (e.g. `anthropic/claude-haiku-4-5-20251001`). Glob patterns (`*sonnet*`), bare model IDs, and `:thinking` suffixes — which pi itself supports — are silently dropped here. pi's `/scoped-models` picker writes exact entries, so the limitation is invisible if you configure scope through the UI. Hand-edited globs produce an empty allowed set (scope check becomes a no-op).

**No-op safety:** if `enabledModels` is missing or empty in pi's settings, scope check skips entirely — no false positives, no spurious errors.

## Persistent Settings

Runtime tuning values set via `/agents` → Settings (max background concurrency, max foreground concurrency, max nested concurrency, nested depth, default max turns, grace turns, headless wait, fallback agent, default join mode, scheduling on/off, workflows on/off, scope models on/off, disable defaults on/off, strict agent files on/off, package agents on/off, package workflows on/off, background spawns on/off, remember agents on/off, subagent session layout per-parent/flat, agent tool exposure on/off, worktree isolation on/off, worktree timeout, agent mentions model/direct/off, output transcript on/off, tool description full/compact/custom, fleet view on/off, usage reporting on/off, cost display on/off, model display on/off, UI style pi/claude, viewer style chat/compact, uncut prompt providers) persist across pi restarts. Two files, merged on load:

Settings and agent files follow the **active session's** project root, not the directory pi was launched from. A session resumed from another directory re-reads its own `subagents.json` and `.pi/agents/` at `session_start`, and `/agents → Settings` writes to that project. Nested spawns use their parent's config root, as before. The agent registry is process-wide: when an SDK host runs two sessions with different project roots and they spawn at the same time, the last reload wins. A single session per process, and the ordinary resume case, follow their own project.
- **Global:** `~/.pi/agent/subagents.json` — your machine-wide defaults. Written by `/agents` → Settings when the project has no `subagents.json` of its own.
- **Project:** `<cwd>/.pi/subagents.json` — per-project overrides. Written by `/agents` → Settings when the file already exists; a settings change never creates one.

**Precedence:** project overrides global on any field present in both. Missing fields fall back to the hardcoded defaults (max background concurrency `10`, max foreground concurrency `0` = unlimited, max nested concurrency `10`, default max turns unlimited, grace turns `5`, headless wait `0` = no limit, nested depth `2`, worktree timeout `30` s, tool exposure `direct`, agent tool exposure `on`, subagent session layout `per-parent`, join mode `smart`, defaults enabled).

**Headless wait** (`headlessWaitMinutes`, default `0` = no limit, max `1440`): how long a [headless](#headless-mode-pi--p) parent waits for background work after its turn ends. When the limit passes, pi-subagents writes `[pi-subagents] Background work still running after <n> min (…); stopping it.` to stderr, stops the agents and workflows, and lets pi exit without another turn. `10` matches Claude Code's default ceiling; each wait gets the full limit, and a turn in between restarts it. Interactive and RPC sessions never wait, so the setting does nothing there.

**Prompt cache retention** (`cacheRetention`, default `inherit`): accepted values are `inherit`, `none`, `short` and `long`, settable in `subagents.json` (project over global) and in `/agents → Settings`. `inherit` leaves Pi's request options unchanged, including its `PI_CACHE_RETENTION` environment default; the other values supply `cacheRetention` on each child session's model calls when the request does not already specify one, without changing the parent session or process environment. An agent file's `cache_retention:` outranks the setting for that agent, and an explicit per-request value — pi passes `none` for compaction and branch summaries — outranks both. The value is read when each child session is created, so nested, workflow, scheduled, reopened and mention-clone sessions all use it, and a change applies to agents started after it. This exists because a parent on a one-hour cache would otherwise make every short-lived child pay the one-hour cache-write rate.

**Tool exposure** (`toolExposure`, default `direct`): a file-only setting controlling how the model reaches this extension's two orchestration tools. `direct` declares `Agent` and `SubagentWorkflow` on every turn, schema and description included. `deferred` leaves them out of the default tool set, so pi's built-in `tool_search` finds and activates one only on a turn that needs it — the Agent tool's description is the largest single item in this extension's per-turn tool payload. The saving is workload-dependent: a session that does end up delegating pays a `tool_search` round trip, which can cost more than the declaration it avoided, so benchmark it against your own use. `tool_search` must be enabled (`"defaultTools": ["+tool_search"]`); without it, deferred tools are unreachable and a warning is written at `session_start`. Read once at tool registration, so a change applies on the next pi session. Agent mentions in `model` mode ride the Agent tool and therefore also depend on `tool_search` under `deferred`; use `agentMentions: "direct"` or `direct` exposure if that matters.

**Agent tool exposure** (`agentToolExposure`, default `on`): whether the main model gets the `Agent` tool. `off` removes it from the active tool set, so the model is never told it exists and cannot start agents itself; only the model loses it — `SubagentWorkflow` and the agents a workflow starts, `get_subagent_result`/`steer_subagent`, a typed `@type` mention, running agents, scheduled jobs and cross-extension RPC keep working. `/agents tool on|off` overrides the setting for one session and is remembered across resume and reload (a custom `subagents:agent-tool` entry records whether the switch withheld the tool); turning it back on restores the tool only if the switch took it, never when pi left it out with `--tools`/`--exclude-tools`. The setting applies immediately in `/agents → Settings` and at `session_start`; this is separate from the file-only `toolExposure` (`direct`/`deferred`) above. Known limitation: under `toolExposure: "deferred"`, pi’s `tool_search` can activate `Agent` after the switch removed it; there is no activation hook to re-check.

**Required extensions** (`requiredExtensions`, file-only, read from the global file only): handler-only extensions loaded into every subagent session, whatever the agent's own `extensions` / `exclude_extensions` say and `isolated: true` included, while their tools stay out of the child's tool scope. Use it for machine-level policy a project must not be able to weaken — logging, guardrails. Entries resolve against `~/.pi/agent` unless absolute or `~/`-prefixed, and a copy of the list in a project file is dropped. A malformed global file, a missing extension or one that fails to bind fails the spawn with the reason, instead of running the child without the policy.

**Filter:** the Settings page has a filter line above the rows. Type to narrow the list by label, `↑`/`↓` move within the matches, and Enter on a numeric row opens that row's editor. Esc closes the page; Backspace edits the filter.

**Nested depth** (`maxSubagentDepth`, default `2`): the hard ceiling on [nested delegation](#nested-subagents), counted from the main session (main = 0, its subagents = 1). `0` or `1` disables nested subagents entirely, even for agents that set `allowed_subagents` — see the [depth table](#nested-subagents). Read when a subagent session is built, so a change applies to agents started after it.

**Fallback agent** (`fallbackSubagent`, default `general-purpose`): the agent used when a caller-supplied `subagent_type` doesn't resolve to exactly one enabled agent — unknown, disabled, or ambiguous because two agents differ only by case. Name any enabled agent to route those calls there instead, or set `none` for **strict**, fail-closed dispatch: the call is refused with an error listing the available types, and nothing spawns. Strict mode matters most for background and scheduled calls, which would otherwise start executing a substituted agent before the caller learns anything. Also settable from `/agents → Settings → Fallback agent`. Every other value is read as an agent name, so a mistaken `off` fails loudly at dispatch rather than meaning one thing in the settings file and another in the resolver. A fallback agent that is itself unknown or disabled is a misconfiguration and is reported rather than quietly replaced. Note the default is unchanged and stays permissive by design: with `disableDefaultAgents` and no `general-purpose` of your own, an unresolvable type still resolves to a built-in config carrying *all* tools — set `none` (or name one of your own agents) to close that.

**Strict agent files** (`strictAgentFiles`, default `false`): when on, an unreadable or unparseable [agent file](#custom-agents) aborts extension load at startup and names the file, instead of being skipped with a warning — so a checked-in `.pi/agents/` can't silently fall through to a same-named agent from another location. Startup only: the mid-session reload that runs on each `Agent` call and workflow run keeps warning either way, since a bad edit shouldn't kill a session on an unrelated spawn. Also settable from `/agents → Settings → Strict agent files`.

**Package agents / package workflows** (`packageAgents` and `packageWorkflows`, both default `true`): whether agents and workflow scripts declared by installed pi packages are loaded, and from which packages. `true` admits every declaring package, `false` none, and a list admits only the packages it names — matched case-insensitively against the unscoped short name (`@acme/tools` → `tools`), the full package name, or the settings source string. The two are separate so package agents can be accepted while package workflow scripts are refused; an agent is markdown handed to a model, a workflow is `.js` this extension executes. Toggle both from `/agents → Settings`; an allowlist is hand-written in `subagents.json`, and toggling the row replaces it (the toast names what it replaced). See [Shipping agents in a pi package](#shipping-agents-in-a-pi-package).

**Disable defaults** (`disableDefaultAgents`, default `false`): when on, the three built-in agents (general-purpose, Explore, Plan) are not registered — only your project/global custom agents are advertised and spawnable. User-defined agents are unaffected, including ones that override a default by name. The Agent tool's type list updates on the next pi session (the tool schema is registered at startup).

**Agent mentions** (`agentMentions`, default `"model"`): whether [`@handle message`](#agent-mentions) at the prompt addresses that subagent instead of the main model — messaging, resuming or starting it — and whether `@` offers agents alongside pi's file completion. `"model"` and `"direct"` differ only in [who starts an agent that isn't running](#starting-a-new-agent): an off-screen clone of this conversation, via a `<system-reminder>` and a real `Agent` call, or this extension, immediately and with no model call. Messaging and resuming are direct in both. `"off"` gates all three actions plus the suggestion list, so `@` means only "attach a file" again and every `@…` prompt reaches the main model verbatim. Toggle via `/agents → Settings → Agent mentions`; applied live. Only the three strings are read; the booleans this setting once took are dropped, so a file still saying `false` now needs `"off"`.

**Background by default** (`backgroundByDefault`, default `true`): what an `Agent` call that doesn't say means. On — following Claude Code — the agent runs detached, the call returns its ID immediately, and a completion notification carries a preview of the result (`get_subagent_result` for the full text). Set `false` to restore the previous behaviour, where an unqualified spawn blocked the turn and returned its output inline. An explicit `run_in_background` on the call, or in an agent file's frontmatter, overrides this in both directions; the setting only decides what "unspecified" means. **Top-level only** — a nested spawn (an agent spawning its own) still defaults to foreground so simple sub-tasks return inline; explicit `run_in_background: true` delivers a `<task-notification>` completion steer to the parent subagent when the child finishes. Toggle via `/agents → Settings → Background by default`; applied live.

**Remember agents** (`rememberAgents`, default `true`): whether subagents persist their pi session, which is what lets [`@handle`](#agent-mentions), `Agent({ resume })` and a workflow's `resume` reopen an agent's conversation after its in-memory record has been evicted. With the default, top-level subagents write a session file; `sessionLayout` decides where. Agents spawned by another agent are excluded — they get no handle, so nothing could reopen their transcript. A custom agent's `persist_session` frontmatter overrides this per agent, in both directions. Toggle via `/agents → Settings → Remember agents`; with it off, handles expire with their record (roughly ten minutes past completion, and only once the result has been read) and `@explore` then starts a fresh agent rather than resuming — the behaviour before this setting existed — and a later `resume` is refused because nothing was saved. When pi's `/fork` or `/clone` copies a session, resuming one of its agents from the copy forks that agent's session too, so the two parents never write into one file. That agent's `.output` transcript in the copy starts at the resume.

**Subagent session layout** (`sessionLayout`, default `per-parent`): where a persisted subagent's session file goes. `per-parent` saves it in a folder named after the session that spawned it, beside that session's file (`<sessions dir>/<parent-session-id>/`). pi reads its sessions folder one level deep, so `pi --continue`, `/resume` and `pi --session <id>` see only your own conversations; open a subagent's session with `pi --session <path>`. To find one, list that folder: files are named `<creation-timestamp>_<session-id>.jsonl`, `ls -t` puts the most recently written first, and each file's first user message holds the prompt the agent was given (after the parent's conversation, for `inherit_context` agents). Deleting a conversation in `/resume` leaves its folder, which you can delete by hand. `flat` saves it in pi's own session folder for the agent's cwd, as before: normally beside the spawning session, where `/resume` lists it nested under its parent and, after a crash, `pi --continue` may open it instead of your conversation. A subagent in a worktree, or under `pi --session-dir`, lands in pi's default folder for its cwd instead. An agent's `session_dir` frontmatter wins over both. Sessions saved before the setting existed stay where they are. A spawning session without a file (`--no-session`) leaves its subagents where pi would put them.

**Output transcript** (`outputTranscript`, default `true`): the project/global default for writing each subagent's `.output` transcript. Toggle via `/agents → Settings → Output transcript`, or set `false` in `subagents.json` to make transcripts opt-in project-wide — useful when run transcripts shouldn't sit on disk for backup or DLP tooling to pick up. A custom agent's `output_transcript` frontmatter overrides this per agent. Applied live at spawn time. Governs only the transcript, not `persist_session`, worktree commits, or memory files.

**Worktree timeout** (`worktreeTimeoutSeconds`, default `30`): seconds `git worktree add` may take before the spawn fails. Accepted range 30–3600. Raise it on a repository big enough that a checkout takes longer than the default; a timed-out checkout is removed rather than left half-registered, and the failure message names this setting. Read when the worktree is created, so a change applies to the next isolated spawn.

**Worktree isolation** (`worktreeIsolation`, default `true`): whether `isolation: "worktree"` may create a worktree at all. Toggle via `/agents → Settings → Worktree isolation`, or set `false` in `subagents.json` on a repo where a copy costs too much time or disk. Off, the `Agent` tool's `isolation` parameter is dropped from the schema entirely and the bullet describing it leaves the tool description with it — nothing to pass, and no context spent describing it — and worktrees are refused on every other path too (agent files, scheduled jobs, cross-extension RPC). The `/agents` agent-file generator stops offering the `isolation:` frontmatter field too, so a generated agent can't bake in a request that would be refused. A requested worktree is downgraded to a normal run rather than failing the call, since declining one is the point; there is deliberately no note on the result, which is exactly why the prose has to go when the parameter does. The refusal applies immediately; the parameter and its prose appear or disappear on the next pi session. See [Turning worktrees off](#turning-worktrees-off).

**Uncut prompt providers** (`uncutPromptProviders`, default `["claude-bridge"]`): model providers whose append-mode subagents inherit the parent's system prompt uncut rather than having skills, model and cwd sections stripped (`inheritableParentPrompt`). Bridge providers like `pi-claude-bridge` rely on matching the parent's full assembled prompt verbatim to project it into Claude Code's harness without harness leakage; native providers (Anthropic direct API, OpenAI, Ollama, etc.) use the stripped prompt to prevent duplicate skills, model and cwd sections in the child session. Configure in `subagents.json` as a list of provider names, or `[]` to force stripped prompts for all providers.

**Report usage to session** (`reportUsage`, default `false`): whether subagent spend is added to *this* session's own totals. Subagents run in their own pi sessions, so by default pi's footer, statusline and `/cost` count only what the main model spent — a session that delegated most of its work reads as nearly free. Turn it on and each `Agent` / `get_subagent_result` / `steer_subagent` result carries the spend accumulated since the last one, which pi folds into `getSessionStats()`; `/cost` attributes it to the **Tools/summaries** bucket. Toggle via `/agents → Settings → Report usage to session`; applied live.

Three things worth knowing about the numbers. Every token component is reported, `cacheRead` included — the cached prefix genuinely is re-read and re-billed on every call, and pi counts it the same way for the session's own messages, so withholding it would make a subagent's rows count differently from every other row in one total. (The extension's *own* token displays still leave it out, which is a different question: there it inflates a reading of how much work was done.) Cost is pi's own per-message figure, priced from the model's listed rates; a model pi has no rates for contributes zero rather than an estimate. And the context-window percentage is untouched: pi derives it from assistant messages alone, so a delegating session's context doesn't appear to fill up faster. Agents that finish in the background have no tool result of their own to ride on, so their spend is carried by the next one you make — the footer catches up on the following call, not the moment they finish.

**Show cost** (`showCost`, default `false`): whether the subagent surfaces print an estimated cost beside their token counts — the widget (running *and* finished lines), [FleetView](#fleetview), the conversation viewer, foreground results, `get_subagent_result`, and completion notifications:

```text
├─ ⠹ Explore  inspect code · ↻3 · 8.2k token · ~$0.0042 · 4s
✓ Explore  inspect code · ↻8 · 5 tool uses · ~$0.0181 · 12s
```

When several background agents finish together, their notification is topped with the batch total (`3 agents · 45.1k token · ~$0.042`) so the figures don't have to be added up by hand.

The `~` marks it as pi's estimate rather than a billed figure. **A cost is shown only when there is one to show:** a model pi has no pricing data for reports zero, and `$0.00` beside its tokens would say the run was measured and found free rather than never measured — so nothing is printed at all, on every surface. For the same reason a real cost too small to render reads `<$0.0001`. Figures keep cents at minimum and four decimals at most (`~$0.0042`, `~$0.05`, `~$1.24`) — rounding everything to cents would print the same number for runs that differed fourfold.

Independent of `reportUsage`: this one is what you read, that one is what your session counts. Toggle via `/agents → Settings → Show cost`; applied live.

**Show model** (`showModel`, default `false`): whether the widget's running rows and the fleet view rows name the model driving each agent and the thinking level it is running at:

```text
├─ ⠹ Explore  inspect code · sonnet 4.6 · high · ↻3 · 8.2k token · 4s       widget
  ○ Explore  inspect code · sonnet 4.6 · high              4s · ↓ 8.2k tokens   fleet view
```

Off by default because the row already carries the description, turns, tool uses, tokens and elapsed time, and every character it gains is one the description loses on a narrow terminal. On a fleet row the pair follows the description, so a narrow terminal cuts it before the agent's name or stats. The other surfaces show the pair either way: the `Agent` tool result names the model beside its tags, and the conversation viewer's `↳` row spells out the canonical `provider/model-id`.

Both places report what the run *actually* used, read back from the child session once pi has resolved its defaults and clamped the level to what the model supports — not what the call asked for. Where those differ, the request is kept beside the effective value rather than dropped, whether pi clamped it or an agent file's frontmatter outranked it:

```text
  ↳ anthropic/claude-haiku-4-5 · thinking: low (asked max) · background
```

Toggle via `/agents → Settings → Show model`; applied live.

**Conversation transcript format**: the conversation viewer renders an agent's transcript with the same components the main screen uses — pi's `AssistantMessageComponent` for assistant text (Markdown, collapsible thinking blocks, abort/error notes) and `ToolExecutionComponent` for tool calls (rich per-tool renderers, expand/collapse, streamed partial output, and a call from an aborted or failed response says so rather than looking pending). Messages the user sent the agent — the spawn prompt, `@handle message` mentions from the main window, hub steering — are labeled `[User]` above a main-screen user bubble, so direct addressing stays attributable in the transcript. Tool renderers resolve through pi's per-session renderer chain (`registerToolRenderer`), so renderer extensions such as pi-ui-enhancement render here exactly as on the main screen. Result surfaces render the agent's report as markdown: `get_subagent_result` (header/status as text, body as markdown, verbose conversation dimmed), the `Agent` tool's expanded result, and expanded completion notifications. The report renderers are display-only and style-independent; see **Viewer style** below for the transcript rendering.

**Viewer style** (`viewerStyle`, default `"chat"`): how the conversation viewer renders an agent's transcript. `"chat"` composes pi's main-screen message components — transcripts look and stream like main-chat output, and renderer extensions apply to them. `"compact"` restores the original flat transcript: `[User]` / `[Assistant]` labels, `───` separators, dim `✻ thinking` previews, `⏺ name(arg)` call lines, and tool results capped to a four-line preview (`o`/`ctrl+o` expands them), with assistant text still rendered as Markdown. Read at render time, so switching applies to an open viewer immediately; also settable via `/agents → Settings → Viewer style`.

**UI style** (`uiStyle`, default `"pi"`): the visual chrome style for overlay windows and the status bar. In `"pi"` style (the default), window borders in the agent hub and conversation viewer use edge-to-edge horizontal rules without outer side rails (`│`) or rounded box corners (`╭`, `╮`, `╰`, `╯`), matching Pi's native chrome conventions, and the status bar displays themed accent indicators and dim counts in Pi's footer. In `"claude"` style, window borders render with Claude Code-style rounded box corners and side rails, and the status bar uses plain text. Applied live; also settable via `/agents → Settings → UI style`.

**Workflows** (`workflowsEnabled`, default `true`): the master switch for scripted workflows. Toggle it via `/agents → Settings → Workflows`, or set it in `subagents.json`. Off, the `SubagentWorkflow` tool is never registered — the model is not told the feature exists and cannot call it, so it costs no tool-spec context — the `/agents → Workflows` entry is hidden, and `--subagents-workflow-file` refuses with a pointer to the setting rather than doing nothing. Read at extension load, so it applies on the next pi session; runs already in flight are left alone.

Leaving it unset is not quite the same as `true`. Unset means *auto*: on, unless another extension already provides a workflow tool, in which case this one warns and stands down for the session. Two orchestrators in one tool spec is a worse default than none — the model has to guess which to call and pays for both descriptions to find out — and the extension that was installed on purpose is the one that should survive. Setting `workflowsEnabled` explicitly pins the answer: `true` keeps ours whatever else is loaded, `false` is off regardless.

The match is on the exact tool names `Workflow` (Claude Code's) and `SubagentWorkflow` (ours), never a substring, so a `list_workflows` or `github_workflow_run` from some CI integration does not silently take the feature down. The check runs at `session_start` and nowhere earlier, because `getAllTools` throws during extension loading and load order means a check at registration time could not see an extension that has not loaded yet — so the tool is registered first and withdrawn from the active set through `setActiveTools`, which rebuilds the system prompt before any turn runs. When the other extension took the `SubagentWorkflow` name itself, pi's first-registration-wins rule already dropped ours, so there is nothing to withdraw and only the menu and the CLI flag come down.

**Tool description** (`toolDescriptionMode`, default `"full"`): which Agent tool description the LLM sees. `"full"` is the rich Claude Code-style prompt (~1,400 tokens with the default agents); `"compact"` is ~75% smaller — one-line agent type list, terse usage notes — for small/local models where tool-spec tokens are expensive. Per-option details stay in the parameter descriptions in every mode (the parameter schema is never customizable). Applies on the next pi session (to nested `Agent` tools, on the next subagent started).

**Workflow reference** (`workflowReference`, default `"inline"`): where the `SubagentWorkflow` script-writing reference lives. `"inline"` keeps it in the tool description, so the model reads it before deciding to call the tool; `"skill"` ships it as the `workflow-authoring` skill instead and leaves a line pointing at it, which moves the same text into the skill roster a model loads on demand. Read once at tool registration, so a change applies on the next pi session.

`"custom"` registers your own description from `<cwd>/.pi/agent-tool-description.md` (project) or `<agentDir>/agent-tool-description.md` (global; project wins). The file is read once at tool registration, so edits also apply on the next pi session. Dynamic parts stay live via placeholders — a static agent list would go stale the moment you add a custom agent:

```markdown
Launch an autonomous agent. Available types:
{{typeList}}

Custom agents live in .pi/agents/ or {{agentDir}}/agents/.
```

Placeholders: `{{typeList}}` (full per-agent descriptions), `{{compactTypeList}}` (first sentence each), `{{agentDir}}`, `{{isolationGuideline}}` and `{{scheduleGuideline}}` (each expands with its own leading newline + `- ` bullet when the matching feature is on — place them directly after your last rule line; empty when [worktree isolation](#turning-worktrees-off) / scheduling is off). Unknown placeholders are left verbatim with a stderr warning; a missing or empty file falls back to `"full"` with a warning. Note the usual trust umbrella: a project-level file shapes the orchestrator's prompt, same as project agents and extensions do.

**Starting point:** copy [`examples/agent-tool-description.md`](examples/agent-tool-description.md) — it reproduces the default full description exactly (a CI test keeps it in sync), so you can trim from a known-good baseline instead of writing from scratch.

**Example — global defaults for a beefy machine:**

```bash
mkdir -p ~/.pi/agent
cat > ~/.pi/agent/subagents.json <<'EOF'
{
  "maxConcurrent": 16,
  "graceTurns": 10
}
EOF
```

Every project now starts with concurrency 16 and grace 10, without ever touching the menu. Individual projects can still override via `/agents` → Settings.

**Failure behavior:** missing file is silent; malformed JSON logs a `[pi-subagents-hub] Ignoring malformed settings at …` warning to stderr; invalid/out-of-range field values are dropped per-field; write failures downgrade the `/agents` toast to a warning with `(session only; failed to persist)`.

## Events

Agent lifecycle events are emitted via `pi.events.emit()` so other extensions can react:

| Event | When | Key fields |
|-------|------|------------|
| `subagents:created` | `Agent`-tool background spawn, a detached resume, or a foreground `Agent` call handed to the background (after its `started`). A [`@handle` mention in `model` mode](#agent-mentions) rides the registered Agent tool and emits too; **not** cross-extension RPC, scheduler, or `direct`-mode mention starts, which are first seen at `subagents:started` | `id`, `type`, `description`, `isBackground` (always `true`) |
| `subagents:started` | Agent transitions to running (including queued→running) | `id`, `type`, `description` |
| `subagents:completed` | Agent finished successfully (background and foreground) | the full `SubagentInfo` ([Snapshots](#snapshots)): `id`, `type`, `description`, `status`, `depth`, `parentAgentId`?, `workflowId`?, `startedAt`, `completedAt`?, `durationMs`, `toolUses`, `result`?, `error`?, `structuredJson`?, `sessionFile`?, `tokens` (display total, `{ input, output, total }` — see the note below), `usage` (the run's spend as a pi `Usage`, descendants included), `ownUsage`? (this agent only) |
| `subagents:failed` | Agent errored, stopped, or aborted (background and foreground) | identical payload to `subagents:completed` — both send `SubagentInfo`, so `status` is populated there too and `error` carries the message only when there is one |
| `subagents:steered` | Steering message accepted from any path (`steer_subagent`, `@handle`, the viewers, `subagents:rpc:steer`) — fires for a *queued* steer as well as a delivered one | `id`, `message` |
| `subagents:paused` | Agent paused by the user or a cross-extension caller — the run was interrupted but its session kept for a later resume; no completion notification or event follows | `id`, `type`, `description` |
| `subagents:resumed` | Agent resumed or continued through the one resume funnel (`/agents resume`, `/continue`, the hub and fleet `p` keys, the run page's `p` and `subagents:rpc:resume`) — fired when the resume is *accepted*, including for a settled record that was never paused (the event means "continued"). Ordering against `:started` is not fixed: a resume that starts its run (or drains a re-queued spawn) straight away emits `started` first, one that re-queues behind the concurrency limit emits `resumed` first, and a gate-parked resume continues the original run with no new `started` at all. Not emitted for the `Agent` tool's `resume` parameter, an `@handle` mention or an evicted agent's revive: those start a new run and announce `subagents:started` (a *background* `resume` also announces `subagents:created`) | `id`, `type`, `description` |
| `subagents:usage` | Every assistant message any agent spends on — top-level, nested and workflow children alike, live while it runs | Always: `id`, `type`, `description`, `depth`, `usage` (that one message's spend as a pi `Usage`; never emitted for a message that spent nothing). Omitted when unknown, never `undefined`: `model` (`provider/id`) and `thinking` (the effective level) until the session has reported them; `requestedThinking`, only when the agent did not get the level it asked for; `parentAgentId`, nested agents only; `workflowId`, a workflow's agents only |
| `subagents:compacted` | Agent's session successfully compacted | `id`, `type`, `description`, `reason` (`"manual"` / `"threshold"` / `"overflow"`), `tokensBefore`, `compactionCount` |
| `subagents:child:session-created` | An agent's session exists and its extensions are about to load: synchronously, before the child's own `session_start`, for every agent (top-level, nested, workflow) and again when an evicted agent is reopened | the agent fields, `sessionId`, `parentSessionId` (the spawning session) |
| `subagents:child:bound` | The child's extensions have loaded; not emitted when loading failed | same as `session-created` |
| `subagents:child:disposed` | Once per `session-created`: when the session is torn down (record removal or quit), or when the run failed while starting up. Not after each run — a finished agent keeps its session for resume | same as `session-created` |
| `subagents:disposed` | End of `session_shutdown`, after every agent is stopped and every child session has shut down — no `subagents:usage` can follow it. A ledger flushing in its own `session_shutdown` may run before the agents are aborted; flush again here, **synchronously** (`writeFileSync`, not `fs.promises`): `emit` does not await listeners and pi calls `process.exit` once the shutdown handlers return, so nothing after a listener's first `await` is guaranteed to run | `{}` |
| `subagents:workflow_started` | A `SubagentWorkflow` run started | `WorkflowInfo`: `id`, `name`, `status`, `startedAt`, `durationMs`, `agentCount`, `doneCount`, `failedCount`, `totalTokens`, `totalToolCalls`, `phaseLabel`, `description`?, `toolCallId`?, `completedAt`?, `error`?, `args`? (the call's `args`, when it passed any) |
| `subagents:workflow_settled` | A run finished, failed or was killed | identical payload, with `status` and `completedAt` set, plus `result` when the script returned a value |
| `subagents:scheduled` | Schedule lifecycle change | `type` (`"added"` / `"removed"` / `"updated"` / `"fired"` / `"error"`) plus: `added`/`updated` → `job`; `removed` → `jobId`; `fired` → `jobId`, `agentId`, `name`; `error` → `jobId`, `error` |
| `subagents:scheduler_ready` | Scheduler bound to session, enabled jobs armed | `sessionId`, `jobCount` |
| `subagents:ready` | RPC handlers registered and armed — fired on session start; not emitted in a session that excludes pi-subagents-hub | `{}` (empty object) |
| `subagents:settings_loaded` | Persisted settings applied at extension init, and again for the active session's project at `session_start` | `settings` (merged global + project) |
| `subagents:settings_changed` | `/agents` → Settings mutation was applied | `settings`, `persisted` (`boolean` — `false` on write failure) |

`subagents:started`, `:completed`, `:failed`, `:steered` and `:compacted` are the `AgentManager`-callback events, and they fire for **every** agent — nested subagents and a workflow's children included, with `parentAgentId` / `workflowId` set and `depth` saying how deep. Filter on those two fields to see only the session's own agents. Their payload is the same `SubagentInfo` the completion events carry. Nested children still notify their parent through their own completion message and get no saved record, widget row or turn of their own. `subagents:paused` and `:resumed` are not scoped that way — the pause/resume funnel fires for whatever record the caller resolved, a workflow's child included. `subagents:usage` is the one event that is not scoped at all, on purpose: it is a ledger, not a lifecycle. It fires once per message for every agent, so summing `usage.cost.total` across it gives what this session's subagents spent, each message counted exactly once under the agent that spent it — unlike the ancestor records, which fold a nested child's spend into every parent. It fires regardless of `reportUsage`, which decides only whether the parent session's own totals include the spend.

`subagents:usage` is the exception, and on purpose: it is a ledger, not a lifecycle. It fires once per message for every agent, so summing `usage.cost.total` across it gives what this session's subagents spent, each message counted exactly once under the agent that spent it — unlike the ancestor records, which fold a nested child's spend into every parent. It fires regardless of `reportUsage`, which decides only whether the parent session's own totals include the spend.

A top-level background agent writes checkpoint `subagents:record` entries while queued and once its session exists, and every top-level settle writes a final one; a `SubagentWorkflow` run writes `subagents:workflow-run` records at start and settle. The next session reads the latest record per id/run to report work a previous session lost, once, in a `subagent-notification` message (`details.lostWork: true`), and to rebuild `@handle` names. A `stopped` record with `stopReason: "session_end"` or a `killed` run record with `stopReason: "session_end"` was stopped by the session shutting down, not the user.

`tokens.total` = `input + output + cacheWrite`. `cacheRead` is excluded — each turn's `cacheRead` is the cumulative cached prefix re-read on that one API call, so summing per-message would over-count it as a measure of work done. Use `contextUsage.percent` (surfaced as `(NN%)` in the widget) for current context size.

`usage` answers the other question — what was billed — and so does include `cacheRead`, because the prefix really is re-read and re-charged on every call. It is a pi `Usage`, the same shape pi puts on `ToolResultEvent` and `AssistantMessage`, so `usage.cost.total` is where a listener already expects the money and anything pi adds to `Usage` arrives without a change here. Neither field derives from the other; `tokens` is a view model, `usage` is the data.

## Cross-Extension RPC

Other pi extensions can spawn and stop subagents programmatically via the `pi.events` event bus, without importing this package directly.

All RPC replies use a standardized envelope: `{ success: true, data?: T }` on success, `{ success: false, error: string }` on failure.

**Full reference:** [`docs/rpc.md`](https://github.com/tintinweb/pi-subagents/blob/master/docs/rpc.md) — the complete spawn-option surface (including the fields that are silently stripped), every error string, the completion-notification race, the `Symbol.for("pi-subagents:manager")` registry, and what the `ping` reply's `capabilities` does and does not promise. [`tintinweb/pi-tasks`](https://github.com/tintinweb/pi-tasks) is the reference implementation.

### Discovery

Listen for `subagents:ready` to know when RPC handlers are available:

```typescript
pi.events.on("subagents:ready", () => {
  // RPC handlers are registered — safe to call ping/spawn/stop
});
```

`subagents:ready` fires only when pi-subagents-hub is actually loaded **and bound** in the current session. A session that excludes it (via an agent's `extensions:`) emits no `subagents:ready` and does not answer the RPC channels — exactly as if pi-subagents-hub were not installed. Treat "no `subagents:ready`" as "not available here" and give discovery a timeout rather than waiting indefinitely.

### Ping

Check if the subagents extension is loaded, get the protocol version, and see which request channels it answers:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:ping:reply:${requestId}`, (reply) => {
  unsub();
  if (!reply.success) return;
  console.log("Protocol version:", reply.data.version);
  // The request channels this build answers — "spawn", "stop", "pause",
  // "resume", "consume", "steer", "get", "list". Older builds omit the field.
  const capabilities: string[] = reply.data.capabilities ?? [];
  // Additions that are not channels (they change a reply or an event, rather
  // than adding one). Append-only: check with `.includes(...)`.
  const features: string[] = reply.data.features ?? [];
  if (capabilities.includes("consume")) {
    // safe to consume results on this build
  }
});
pi.events.emit("subagents:rpc:ping", { requestId });
```

### Snapshots

A listener that loaded after the events it needed had already fired can read state instead of waiting for the next event. `subagents:rpc:get` (`{ requestId, agentId }`) returns `{ agent }` and `subagents:rpc:list` returns `{ agents }`, each an array of the same shape the completion events carry — plus `notificationPending`, set while a finished agent's completion is still waiting for the parent's next turn, and `settling` on a terminal agent whose tree still has a run in flight. Nested and workflow-owned agents are included, with `parentAgentId` / `workflowId` set; the caller filters. A record stays readable for the ten minutes the manager keeps it after it settles.

`capabilities` is derived from the handlers this build installs, so it cannot drift from what the extension actually answers. It lists channels, not behaviour: it does not say whether `scopeModels` is enforced or worktree isolation is enabled, so error envelopes stay authoritative. A reply with no `capabilities` field comes from a build that predates it — read it as version 2 alone (`ping`, `spawn`, `stop`) and keep the send-and-timeout fallback for the rest.

### Spawn

Spawn a subagent and receive its ID:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:spawn:reply:${requestId}`, (reply) => {
  unsub();
  if (!reply.success) {
    console.error("Spawn failed:", reply.error);
  } else {
    console.log("Agent ID:", reply.data.id);
  }
});
pi.events.emit("subagents:rpc:spawn", {
  requestId,
  type: "general-purpose",
  prompt: "Do something useful",
  options: { description: "My task", isBackground: true },
});
```

`options` is the manager's spawn-option object, not the `Agent` tool's parameter schema — the background flag is `isBackground`, and the tool's snake_case `run_in_background` is forwarded verbatim and ignored. Every RPC spawn returns its id immediately and runs detached either way; `isBackground: true` is what makes the agent occupy one of the `maxConcurrent` slots (and queue behind them when they are full). It does not affect `subagents:created`, which is never emitted for an RPC spawn at all — the first event you see for one is `subagents:started`. Leaving it unset starts the agent immediately regardless of the limit. `maxConcurrentForeground` never applies here whatever `isBackground` says: it bounds only spawns a caller is blocking on inline, and every RPC spawn is detached. A top-level RPC spawn renders in FleetView while it runs, with the same live tool activity and turn counter an `Agent`-tool spawn gets. Nested spawns appear indented under their parent.

`options.model` accepts either a `Model` object (e.g. `ctx.model`) or a `"provider/modelId"` string — strings are resolved against `ctx.modelRegistry` at the RPC boundary, so cross-extension callers can forward serializable values without losing auth context. Resolution is fuzzy, so a bare `"sonnet"` can land on a provider you never named: with [Model Scope](#model-scope) on, an override that resolves outside `enabledModels` is refused with an error envelope listing the allowed models, exactly as a caller-supplied `Agent({ model })` is. `null` means unset — the agent inherits, same as omitting the field.

`options.cwd` (absolute path to an existing directory — anything else returns an error envelope; `null` means unset) runs the agent in a different working directory than the parent session. Its tools operate there and the prompt's environment block describes it, but **`.pi` config still loads from the parent session's project** — the target directory's `.pi` extensions never execute, and its agents/skills/settings are not picked up. Combined with `isolation: "worktree"`, the worktree is created *from* the target directory's repo, the agent works at the equivalent subdirectory inside the copy (a monorepo-package cwd stays scoped to that package), and the resulting `pi-agent-*` branch lands in that repo — the completion message names it. On session end, worktree registrations are pruned in every repo that received one; only a hard crash can leave a stale entry (then: `git worktree prune` in the target repo). Agents with `memory:` keep reading/writing the parent project's memory.

### Stop

Stop a running agent by ID:

```typescript
const requestId = crypto.randomUUID();
const unsub = pi.events.on(`subagents:rpc:stop:reply:${requestId}`, (reply) => {
  unsub();
  if (!reply.success) console.error("Stop failed:", reply.error);
});
pi.events.emit("subagents:rpc:stop", { requestId, agentId: "agent-id-here" });
```

The reply waits until the agent **and every agent it owns** have no run in flight — a stopped agent's tool call that ignored the abort can still land — and returns `{ settled }`. It gives up after 5 s by default; pass `settleTimeoutMs` (max 60 s) to change that. `settled: false` means the bound passed before the tree finished: `subagents:rpc:get` reports that agent as `settling`, and a later stop waits again.

### Pause and resume

Pause suspends the run instead of aborting it: the agent's record and session stay alive, and the run parks at its next boundary — before a not-yet-started tool call, or before the next model request. Pausing a top-level agent also parks its active background nested children, at any depth; each gets its own manifest row carrying its `parentAgentId`, `depth`, `maxSubagentDepth` and `rootSessionId`, so `/continue` restores it under the parent's revived id. A nested child still cannot be paused on its own — it refuses like any other owned record; the parent is the only surface that parks it. A tool already executing finishes and its result is persisted; pending calls stay unanswered (no synthetic results) until resume. The parked run also hands its concurrency slot back, so agents queued behind it start while it is parked (see [Concurrency](#concurrency)); resuming re-takes the slot first, and a resume whose pool is full is queued rather than run over the limit. Resume reopens the gate and the same run continues — **no continuation prompt is ever sent**; the transcript itself is what continues (`@handle <text>` mentions still carry your typed text). Pausing emits `subagents:paused` and resuming emits `subagents:resumed` (the same pair every surface emits — `/agents`, `/continue`, the hub and fleet `p` keys, the run page's agent `p` and `subagents:rpc:resume` all ride one funnel each, so listeners cannot see them differ). A pause emits **no** completion event or notification — it is not an outcome — and a resumed run settles with `subagents:completed` or `:failed` like any other. `subagents:resumed` fires when the resume is accepted, not when a turn starts, so a run still alive behind its gate emits no new `subagents:started`. The `Agent` tool's `resume` parameter, an `@handle` mention and `/agents revive` are deliberately outside that funnel: they start a new run and announce `subagents:started` (a background `resume` also announces `subagents:created`) instead.

```typescript
pi.events.emit("subagents:rpc:pause", { requestId, agentId: "agent-id-here" });
pi.events.emit("subagents:rpc:resume", {
  requestId: crypto.randomUUID(),
  agentId: "agent-id-here",
  // Optional and only honoured for a non-parked record resumed with typed text
  // (an `@handle`-style redirect). A parked agent's resume is always bare —
  // its own transcript is what continues.
  prompt: "focus on the flaky tests only",
});
```

Pause is refused (`success: false`) for an agent that is worktree-isolated (the settle path would commit and delete its tree), owned by another agent or a workflow (that owner is waiting on it), foreground (a caller is blocked on it), still starting, or already settled; resume is refused for an agent still running or queued, and for one with neither a session nor a parked queue position. A successful resume of a parked agent may nevertheless report the record as `queued` — its reply is still `success: true`, and the run reopens when its pool has room. An accepted pause or resume announces itself on the same `subagents:paused` / `subagents:resumed` events the UI surfaces emit. Refusals are safe to retry after the agent's state changes — nothing is consumed by a failed attempt.

### Consume

Say that an agent's result has been shown to the model, so its completion notification is not delivered on top of it:

```typescript
pi.events.emit("subagents:rpc:consume", { requestId: crypto.randomUUID(), agentId: "agent-id-here" });
```

This is the bus-side half of what `get_subagent_result` does when it returns a result. A caller that joins an agent on `subagents:completed` and reports the result itself should consume it — otherwise the notification still reaches a parent that has already seen the result, costing a model call to dismiss. Fire-and-forget is the intended use: the reply carries nothing to act on, and the channel is outside the `subagents:rpc:ping` *version* handshake, so a caller can send it unconditionally and an older extension that has no handler simply keeps notifying. A build that answers the ping with a `capabilities` array says there whether the channel exists, so a caller that wants to know first can gate on `capabilities.includes("consume")` instead. Consuming a running or unknown agent is refused (`success: false`) and changes nothing — a running agent has no result to have been read, and its notification is still the caller's only signal that it finished.

### Steer

Deliver a message to a running agent you spawned, when something it needs arrives mid-run (the bus-side half of `steer_subagent`):

```typescript
pi.events.emit("subagents:rpc:steer", { requestId: crypto.randomUUID(), agentId: "agent-id-here", message: "A second check failed on the same head; include it before you push." });
```

Same ownership guard as stop; `Agent is not running` once the agent has settled. A successful steer emits `subagents:steered`. Check `capabilities.includes("steer")` on a `ping` reply as a preflight; a build that does not advertise `capabilities` is predating the field, so fall back to a timeout on the reply channel.

Reply channels are scoped per `requestId`, so concurrent requests don't interfere.

## Persistent Agent Memory

Agents can have persistent memory across sessions. Set `memory` in frontmatter to enable:

```yaml
---
memory: project   # project | local | user
---
```

| Scope | Location | Use case |
|-------|----------|----------|
| `project` | `.pi/agent-memory/<name>/` | Shared across the team (committed) |
| `local` | `.pi/agent-memory-local/<name>/` | Machine-specific (gitignored) |
| `user` | `<agentDir>/agent-memory/<name>/` (default `~/.pi/agent/agent-memory/`, honors `PI_CODING_AGENT_DIR` and `--agent-dir`) | Global personal memory |

The `user` scope previously hardcoded `~/.pi/agent-memory/`. If that legacy directory exists for an agent and the new location doesn't, it keeps being used — existing memories aren't orphaned.

Agent names must start with an ASCII letter or digit and use only `A-Z`, `a-z`, `0-9`, `.`, `_`, and `-` after that; names starting with `_` or `-` are hashed, and a leading dot is rejected. Other names use a reserved `.encoded-<sha256>` directory instead of the literal name; existing memory under an older alias is not migrated.

Memory uses a `MEMORY.md` index file and individual memory files with frontmatter. Agents with write tools get full read-write access. **Read-only agents** (no `write`/`edit` tools) automatically get read-only memory — they can consume memories written by other agents but cannot modify them. This prevents unintended tool escalation.

The `disallowed_tools` field is respected when determining write capability — an agent with `tools: write` + `disallowed_tools: write` correctly gets read-only memory.

`project` and `local` memory refuse a symlinked `.pi`, `agent-memory` or `agent-memory-local`, so a cloned repository can't point an agent's memory outside the project.

## Worktree Isolation

Set `isolation: worktree` to run an agent in a temporary git worktree:

```
Agent({ subagent_type: "refactor", prompt: "...", isolation: "worktree" })
```

The agent gets a full, isolated copy of the repository. Successful cleanup removes the worktree directory. Result reads wait for cleanup to finish so branch notes and recovery warnings are complete. Failed preservation keeps it for manual recovery:
- **No changes:** worktree is cleaned up automatically, no branch
- **Changes made:** changes are committed to a new branch (`pi-agent-<id>`), and the result names the branch and the `git merge` command for it. The branch is the only artifact — the worktree path is gone, so nothing points into it
- **Agent committed its own work:** the branch is created at the agent's HEAD, preserving its commits (uncommitted leftovers are committed on top first)
- **Preservation fails:** the worktree remains on disk instead of deleting files or detached commits. The result names the recovery path. Recover the files manually before removing that directory.

A resumed agent never gets a worktree, as in Claude Code: a fresh copy of HEAD would not hold its earlier edits. This covers `Agent({ resume })` and `@handle` once the record is evicted, and a workflow's `resume`. If its worktree held changes, the resume is refused with "its worktree no longer exists"; the work is on its branch. If the worktree held none, the agent continues in the main checkout without isolation.

The agent's system prompt names the worktree as an isolated copy and tells it to work only there, even if other instructions name the main checkout — otherwise an inherited parent prompt or a task prompt mentioning the project path walks it straight back out of the copy. This is a directive, not a sandbox: an agent with shell access can still `cd` out, so don't rely on `isolation` alone to protect the main checkout.

The automatic preservation commit uses `--no-verify`, so local pre-commit hooks can't block it — the commit is local-only and never pushed, and pre-push/server-side hooks still apply.

If the worktree cannot be created (not a git repo, no commits, or `git worktree add` fails or times out), the `Agent` call fails with a clear error instead of running unisolated — `isolation: "worktree"` is a strict guarantee, not a hint. The checkout timeout is 30 seconds by default; raise `worktreeTimeoutSeconds` on a large repository, and see [Worktree timeout](#persistent-settings). The call is reported as a failed tool call, not as a subagent that ran and returned that message, so the model doesn't retry it as if the agent had merely reported a problem. Initialize git and commit at least once, or omit `isolation`.

A worktree is a *copy*, so the agent cannot see uncommitted or staged changes in the main checkout. Never use it to review a working-tree or staged diff: the agent finds an empty `git diff` and reports nothing wrong.

### Turning worktrees off

Three levers, from narrowest to broadest:

- **Per call** — omit `isolation`, or pass `isolation: "off"`. The explicit value exists because some models fill every optional parameter they are offered; with `worktree` as the only legal value they had no way to decline one (#231, #184).
- **Per agent** — `isolation: off` in an agent file. Frontmatter is authoritative, so this refuses a worktree even when the caller passes `isolation: "worktree"` — the only way to override a caller. Workflow `agent()` calls are the exception: as in Claude Code, only the script's option decides there.
- **Per project** — `"worktreeIsolation": false` in `subagents.json`. The `Agent` tool's `isolation` parameter disappears from the schema entirely, along with the usage-note bullet that describes it (so it costs the model no context and cannot be passed), and worktree creation is refused on every other path too: agent files, scheduled jobs, and cross-extension RPC. The `/agents` generator also stops offering `isolation:` when writing a new agent file. Use it on a repo large enough that a copy costs real time and disk. The schema and the description are both built at tool registration, so they appear or disappear in the next pi session; the refusal itself takes effect immediately.

  Schema and prose are gated together on purpose. Leaving the bullet in would teach the model to pass a field that is no longer declared — accepted silently, then dropped — and since a refused worktree carries no note on the result, the model would have every reason to go on reporting a `pi-agent-*` branch that was never created. A custom tool description should use the `{{isolationGuideline}}` placeholder rather than hardcoding the bullet, for the same reason.

## Skill Preloading

Skills can be preloaded by name and injected into the agent's system prompt:

```yaml
---
skills: api-conventions, error-handling
---
```

**Discovery roots** (checked in this order, first match wins):

| Scope | Path | Source |
|---|---|---|
| Project | `<cwd>/.pi/skills/` | Pi-standard |
| Project | `<cwd>/.agents/skills/` | [Agent Skills spec](https://agentskills.io/integrate-skills) |
| User | `$PI_CODING_AGENT_DIR/skills/` (default `~/.pi/agent/skills/`) | Pi-standard |
| User | `~/.agents/skills/` | [Agent Skills spec](https://agentskills.io/integrate-skills) |
| User | `~/.pi/skills/` | Legacy (pre-Pi) |

**Per root, a skill named `foo` resolves to the first of:**

- `<root>/foo.md` — flat file at the top level
- `<root>/foo/SKILL.md` — directory skill (top-level)
- `<root>/*/.../foo/SKILL.md` — directory skill, found by recursive descent

Recursion skips dotfile directories and `node_modules`. A directory that itself contains a `SKILL.md` is treated as a single skill — we don't descend into it. Traversal is byte-order sorted for deterministic resolution across filesystems.

**Security:** symlinks are rejected at every layer (root, flat file, skill directory, `SKILL.md` inside a skill directory) — intentional deviation from Pi, which follows symlinks. Skill names with path-traversal characters (`..`, `/`, `\`, spaces, leading dot, >128 chars) are rejected.

## Tool Denylist

Block specific tools from an agent even if extensions provide them:

```yaml
---
tools: read, bash, grep, write
disallowed_tools: write, edit
---
```

This is useful for creating agents that inherit extension tools but should not have write access.

## Architecture

```
docs/                 # Long-form guides (shipped to npm; README links out to them)
  workflows.md        # SubagentWorkflow: writing, editing, saving and re-running scripts
  rpc.md              # Cross-extension integration: pi.events, subagents:rpc:*, manager registry
skills/
  workflow-authoring/SKILL.md # The script-writing reference, shipped when workflowReference is "skill"
examples/
  workflows/          # Runnable examples, executed by test/workflow-examples.test.ts
  agent-tool-description.md
test/                 # vitest suite; e2e/ and perf/ subdirectories
src/
  index.ts            # Extension entry: tool/command registration, /agents menu, rendering
  types.ts            # Type definitions (AgentConfig, AgentRecord, etc.)
  subagent-info.ts    # The SubagentInfo shape completion events and the get/list RPCs send
  workflow-info.ts    # WorkflowInfo / WorkflowDetail shapes for a run's events and channels

  # Agent registry
  default-agents.ts   # Embedded default agent configs (general-purpose, Explore, Plan)
  custom-agents.ts    # Load user-defined agents from .pi/agents/, .agents/agents/, global agents, and pi packages
  package-resources.ts # Agents/workflows declared by installed pi packages (pi.subagents manifest)
  agent-types.ts      # Unified agent registry (defaults + user), tool name resolution
  agent-file-toggle.ts # Locate/edit an agent's .md: enabled: toggle, eject to frontmatter
  agent-color.ts      # Claude Code/Agency Agents name color parsing and badge rendering

  # Execution
  agent-runner.ts     # Re-exports runAgent/runDurableAgent from runner/
  agent-tool-switch.ts # agentToolExposure off + /agents tool on|off: withhold Agent from the main model
  entry/lost-work.ts  # The lost-work notice built at before_agent_start for previous-session work
  cache-retention.ts  # Per-child model-call prompt cache retention
  runner/
    runner-session.ts # Universal durable execution pipeline with @earendil-works/pi-durable Harness
    durable-tool-bridge.ts # Adapts Pi extension tools, MCP servers, and nested tools to durable ToolRegistration
    runner-types.ts   # Session runner options, state, and dependency interfaces
    branch-selection.ts # The model and thinking level a saved session branch records
  agent-manager.ts    # Agent lifecycle, concurrency queue, completion notifications
  nested-tools.ts     # Delegation tools handed to subagents (nested spawn/collect/steer)
  child-context.ts    # AsyncLocalStorage flag marking work done for a child session
  abortable.ts        # Race a wait against Esc without cancelling the background child
  completion-outbox.ts # Deliver completion notifications at the parent's next boundary, coalesced
  group-join.ts       # `group` join mode: one notification per turn's batch, with timeout
  status-note.ts      # Honest status note + salvaged partial output for non-normal outcomes
  agent-record-entry.ts # `subagents:record` entries (checkpoints + settles), get_subagent_result fallback, handle restore, lost-agent scan
  xml.ts              # Escaping for the <task-notification> payloads
  usage.ts            # Token usage shapes, accumulators, session-stats readers

  # Invocation surface
  invocation-config.ts # Shared tool-parameter schemas (isolation, join, thinking, ...)
  model-resolver.ts   # Model resolution: exact provider/modelId with fuzzy fallback
  enabled-models.ts   # Read pi's enabledModels settings (project over global)
  model-scope.ts      # scopeModels allowlist policy, shared by top-level and nested tools
  mention.ts          # `@handle message` grammar: suggestion triggers and send parsing
  mention-clone.ts    # Run a mention's turn in a cloned conversation, off the main chat
  cross-extension-rpc.ts # ping/spawn/stop/pause/resume/consume/steer/get/list/workflow_get/workflow_list RPC handlers over pi.events

  # Scheduling
  schedule.ts         # SubagentScheduler: cron / +10m / interval / ISO dispatch
  schedule-store.ts   # PID-locked, session-scoped, atomic schedule persistence

  # Cross-restart pause
  main-turn-lock.ts   # Cross-process exclusive lock for the parked main-turn continuation
  pause-store.ts      # /pause manifest: parked agents (and the main turn) that survive quit + reload
  process.ts          # PID liveness probe shared by the pause claim and the continuation lock
  session-continue.ts # Bare continuation seam: heal pending tool calls, continue with no prompt

  # Context & environment
  memory.ts           # Persistent agent memory (resolve, read, build prompt blocks)
  skill-loader.ts     # Preload skills (Pi-standard + Agent Skills spec layouts)
  output-file.ts      # Streaming output file transcripts for agent sessions
  worktree.ts         # Git worktree isolation (create, cleanup, prune)
  prompts.ts          # Config-driven system prompt builder
  context.ts          # Parent conversation context for inherit_context
  settings.ts         # Persistent settings (~/.pi/agent/subagents.json + .pi/subagents.json)
  env.ts              # Environment detection (git, platform)

  workflow/
    meta.ts           # Extract and validate a script's pure-literal `meta` block
    worker-source.ts  # The sandbox: vm context, determinism prelude, script globals
    runtime.ts        # Worker lifecycle, RPC bridge, semaphore, caps, gate/resume
    progress.ts       # Progress event log and every derived view of it (pure)
    host.ts           # WorkflowHost adapter over AgentManager
    task.ts           # local_workflow task record and batched progress updates
    tool-description.ts # Model-facing description carrying the orchestration patterns
    collisions.ts     # Stand-down policy when another extension offers a workflow tool
    saved.ts          # Resolve SubagentWorkflow({ name }) to a script on disk
    json-schema.ts    # Validate a script-supplied JSON Schema
    structured-output.ts # The synthetic tool behind agent(prompt, { schema })
    journal.ts        # Per-run record a later resume uses to skip finished work
    entry.ts          # Workflow session entries: the flag run's card, and the run records resumeFromRunId and the lost-run notice read
  ui/
    agent-widget.ts       # Status bar (running/queued counts) and the formatters, labels and activity helpers every agent surface shares
    fleet-list.ts         # FleetView: navigable agent list below the editor
    agent-tree.ts         # Nested agents laid out under their parent (/agents → Running agents)
    agent-hub.ts          # The Agents & Workflows window: roster + pages, popup or full-screen twin
    workflow-menu.ts      # /agents → Workflows entry; opens the hub on a run's page
    terminal-mouse.ts     # Wheel and drag support for regular TUI mode (mouse capture/restore, SGR parser)
    conversation-viewer.ts # Live conversation overlay for viewing agent sessions
    copy-result.ts        # `c` — copy an agent's settled result (hub transcript + log pages)
    viewer-keys.ts        # Viewer key matchers (scroll, expand and jump) resolved through user keybindings
    agent-mention.ts      # `@` roster (running, resumable, and startable agents) + popup rows
    schedule-menu.ts      # /agents → Scheduled jobs submenu
    select-item.ts        # Collision-safe ctx.ui.select wrapper (numbered rows)
    workflow-card.ts      # Inline workflow card (tool result and session entry)
    workflow-view.ts      # Run/agent rows the hub's W/WA pages read (phase plan, agent row, skip/retry gate)
    window-frame.ts       # The one window: edges, rows, master/detail split, rules, footer, list windowing, height — cloned by no surface
```

## License

MIT — [tintinweb](https://github.com/tintinweb), [ahati](https://github.com/ahati)
