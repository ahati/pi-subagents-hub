import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  getAgentDir,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { type AgentManager, isResumable, isTopLevelAgent } from "../agent-manager.js";
import { reopenTarget } from "../agent-record-entry.js";
import { getDefaultMaxTurns, normalizeMaxTurns } from "../agent-runner.js";
import { getAgentConfig, resolveSpawnType } from "../agent-types.js";
import { runInChildSessionContext } from "../child-context.js";
import { MainTurnLock, withMainTurnLock } from "../main-turn-lock.js";
import { getOutputTranscriptDefault } from "../output-file.js";
import {
  type PausedAgentEntry,
  type PausedWorkflowEntry,
  PauseStore,
  resolvePauseManifestPath,
  resolvePauseStorePath,
} from "../pause-store.js";
import { continueSessionBare, finalReportFromSessionFile } from "../session-continue.js";
import { shadowToolsFactory } from "../shadow-tools.js";
import type { AgentRecord, AgentTombstone } from "../types.js";
import type { AgentActivity } from "../ui/agent-widget.js";
import { pauseWorkflowTask, resumeWorkflowTask, type WorkflowTask } from "../workflow/task.js";
import { type ParkGateController, pauseOwnedChildren, recordName } from "./pause-state.js";

const MANAGER_KEY = Symbol.for("pi-subagents:manager");
const NO_MAIN_TURN_CLAIM_PID = -1;

function resetManifestMainTurnClaim(store: PauseStore): void {
  const latest = store.getMainTurn();
  if (latest?.claim.pid !== process.pid) return;
  store.setMainTurn({
    ...latest,
    claim: { pid: NO_MAIN_TURN_CLAIM_PID, at: new Date().toISOString() },
  });
}

interface ParkedMainTurnResult {
  /** The parked turn was continued and the session switch was adopted. */
  ok: boolean;
  /** The live session was replaced, so the captured command context is stale. */
  adopted: boolean;
}

function notifySafely(
  ctx: { ui: { notify(message: string, level: "info" | "warning"): void } },
  message: string,
  level: "info" | "warning",
): void {
  try {
    ctx.ui.notify(message, level);
  } catch {
    // Session replacement invalidates the command context; recovery remains
    // possible because the lock owner PID is checked on the next /continue.
  }
}

export interface PauseContinueDeps {
  pi: ExtensionAPI;
  manager: AgentManager;
  park: ParkGateController;
  agentActivity: Map<string, AgentActivity>;
  startBackgroundResume: (
    ctx: ExtensionContext,
    existing: AgentRecord,
    prompt: string | undefined,
    opts: { outputTranscript: boolean; maxTurns?: number; toolCallId?: string },
  ) => Promise<AgentRecord | undefined>;
  spawnResolved: (piRef: any, ctxRef: any, type: string, prompt: string | undefined, options: any) => string;
  reloadCustomAgents: () => void;
  resolveModel: (model: string, registry?: any) => any;
  isShowCostEnabled: () => boolean;
  workflowTasks?: Map<string, WorkflowTask>;
  relaunchWorkflow?: (ctx: ExtensionContext, entry: PausedWorkflowEntry) => Promise<boolean>;
  widget?: { update: () => void; ensureTimer?: () => void };
  fleet?: { update: () => void; ensureTimer?: () => void };
}

export function resumeAgentSession(
  ctx: ExtensionContext,
  record: AgentRecord,
  startBackgroundResume: PauseContinueDeps["startBackgroundResume"],
  prompt?: string,
): Promise<boolean> {
  const config = getAgentConfig(record.type);
  return startBackgroundResume(ctx, record, prompt, {
    outputTranscript: config?.outputTranscript ?? getOutputTranscriptDefault(),
    maxTurns: normalizeMaxTurns(config?.maxTurns ?? getDefaultMaxTurns()),
  }).then(resumed => resumed !== undefined);
}

/** Resume every paused nested child of `parent`, so a parent never runs alone. */
export async function resumePausedChildren(
  ctx: ExtensionContext,
  parent: AgentRecord,
  deps: PauseContinueDeps,
): Promise<void> {
  for (const child of deps.manager.listAgents()) {
    if (child.parentAgentId !== parent.id || child.workflowId !== undefined) continue;
    if (child.status !== "paused") continue;
    await resumeAgentById(ctx, child, deps);
  }
}

export async function resumeAgentById(
  ctx: ExtensionContext,
  record: AgentRecord,
  deps: PauseContinueDeps,
  prompt?: string,
): Promise<boolean> {
  let resumed: boolean;
  try {
    resumed = isResumable(record)
      ? await resumeAgentSession(ctx, record, deps.startBackgroundResume, prompt)
      : deps.manager.unpause(record.id);
  } catch (err) {
    // The manager refuses a paused record with no live queue entry, with the
    // reason; `/continue` re-runs that one from its saved prompt instead.
    notifySafely(ctx, err instanceof Error ? err.message : String(err), "warning");
    return false;
  }
  if (resumed) {
    if (isTopLevelAgent(record)) {
      deps.pi.events.emit("subagents:resumed", {
        id: record.id,
        type: record.type,
        description: record.description,
      });
    }
    await resumePausedChildren(ctx, record, deps);
  }
  return resumed;
}

export function pauseAgentRecord(
  record: AgentRecord,
  pi: ExtensionAPI,
  manager: AgentManager,
): string | undefined {
  const refusal = !isTopLevelAgent(record)
    ? "it is owned by another agent or workflow"
    : record.isBackground === false
      ? "it is blocking its caller"
      : record.worktree
        ? "worktree-isolated runs cannot pause"
        : undefined;
  if (refusal || !manager.pause(record.id)) return refusal ?? "not pausable";
  pauseOwnedChildren(record.id, manager);
  pi.events.emit("subagents:paused", {
    id: record.id,
    type: record.type,
    description: record.description,
  });
  return undefined;
}

export type PauseSurfaceDeps = Pick<PauseContinueDeps, "pi" | "manager" | "park" | "workflowTasks">;

/**
 * Pause one agent and persist it. Every surface that can pause goes through
 * here, so quitting always finds the park the user saw acknowledged.
 */
export function pauseAgentAndSync(
  ctx: ExtensionContext | undefined,
  record: AgentRecord,
  deps: PauseSurfaceDeps,
): string | undefined {
  const refusal = pauseAgentRecord(record, deps.pi, deps.manager);
  if (refusal === undefined && ctx) {
    syncPauseManifest(ctx, deps.park, deps.manager, deps.workflowTasks);
  }
  return refusal;
}

/** A nested record that must survive a restart with its paused ancestor. */
function isParkableWithParent(record: AgentRecord, park: ParkGateController): boolean {
  // A foreground child's recovery unit is its parent's transcript: its spawn
  // call is the parked parent's pending call, healed on the parent's resume —
  // a row here would revive it beside the healed call's own child. The cost is
  // that after a restart there is no session file to continue from, so the
  // healed call runs the child again from scratch; in session its gate reopens
  // and its transcript stands. Stated in
  // docs/pause-quit-resume-continue.md (FR-P5, §7) — read the plan there
  // before giving this a row.
  if (record.isBackground === false) return false;
  if (record.status === "paused") return true;
  // A running background child would be lost on quit; park its transcript too.
  return record.isBackground === true &&
    record.resultConsumed !== true &&
    typeof record.sessionFile === "string" &&
    park.capturedStatus(record) !== undefined;
}

/**
 * Walk the descendants of the already-paused top-level agents (the map is in
 * spawn order, so a single pass adds each child before its own children).
 */
function parkedNestedDescendants(
  allAgents: readonly AgentRecord[],
  pausedIds: Set<string>,
  park: ParkGateController,
): AgentRecord[] {
  const parked: AgentRecord[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const agent of allAgents) {
      if (agent.parentAgentId === undefined || agent.workflowId !== undefined) continue;
      if (pausedIds.has(agent.id) || !pausedIds.has(agent.parentAgentId)) continue;
      if (!isParkableWithParent(agent, park)) continue;
      pausedIds.add(agent.id);
      parked.push(agent);
      added = true;
    }
  }
  return parked;
}

export function syncPauseManifest(
  ctx: ExtensionContext,
  park: ParkGateController,
  manager: AgentManager,
  workflowTasks?: ReadonlyMap<string, WorkflowTask>,
): void {
  try {
    // Context getters are guarded by pi and can throw after a session switch.
    const sessionId = ctx.sessionManager?.getSessionId?.();
    if (!sessionId) return;
    const store = new PauseStore(resolvePauseStorePath(ctx.cwd, sessionId));
    const previous = new Map(store.list().map(e => [e.id, e.pausedAt]));
    const allAgents = manager.listAgents();
    const topPaused = allAgents
      .filter(isTopLevelAgent)
      .filter(a => a.status === "paused");
    const nestedToPark = parkedNestedDescendants(allAgents, new Set(topPaused.map(a => a.id)), park);
    const entries: PausedAgentEntry[] = [...topPaused, ...nestedToPark]
      .map(a => park.pausedAgentRow(a))
      .filter((a): a is PausedAgentEntry => a !== undefined)
      .map(a => ({ ...a, pausedAt: previous.get(a.id) ?? a.pausedAt }));
    const present = new Set(entries.map(e => e.id));
    for (const [id, entry] of [...park.capturedSettled]) {
      if (manager.getRecord(id)?.resultConsumed === true) {
        park.capturedSettled.delete(id);
        continue;
      }
      const record = manager.getRecord(id);
      const current = record && park.isCapturableResult(record)
        ? { ...park.pauseEntryFor(record), pausedAt: entry.pausedAt }
        : entry;
      if (current !== entry) park.capturedSettled.set(id, current);
      if (!present.has(id)) entries.push(current);
    }
    if (workflowTasks !== undefined) {
      const prevWf = new Map(store.listWorkflows().map(w => [w.id, w.pausedAt]));
      const workflows: PausedWorkflowEntry[] = [...workflowTasks.values()]
        .filter(t => t.status === "paused" && t.journalPath !== undefined)
        .map(t => ({
          id: t.id,
          journalPath: t.journalPath!,
          script: t.script,
          args: t.args,
          toolCallId: t.toolCallId,
          pausedAt: prevWf.get(t.id) ?? new Date(t.pausedAt ?? Date.now()).toISOString(),
        }));
      store.replaceBoth(entries, workflows);
    } else {
      store.replace(entries);
    }
  } catch {
    // Manifest write failed — in-session pause/resume still works.
  }
}

export async function pauseAllCommand(
  ctx: ExtensionCommandContext,
  deps: PauseContinueDeps,
): Promise<void> {
  const { pi, manager, park, workflowTasks } = deps;
  if (!ctx.isIdle()) {
    if (park.armedPause) {
      // Cancel: undo the arm's park, so the tree runs again and the boundary
      // the arm was waiting for lands nothing.
      park.armedPause = false;
      const parkedIds = park.armedPaused;
      park.armedPaused = [];
      let resumedCount = 0;
      for (const id of parkedIds) {
        const record = manager.getRecord(id);
        if (record?.status !== "paused") continue;
        if (await resumeAgentById(ctx, record, deps)) resumedCount++;
      }
      syncPauseManifest(ctx, park, manager, workflowTasks);
      deps.widget?.update();
      deps.fleet?.update();
      const disarmParts = ["Pause cancelled"];
      if (resumedCount > 0) disarmParts.push(`resumed ${resumedCount} agent${resumedCount === 1 ? "" : "s"}`);
      ctx.ui.notify(disarmParts.join(" — ") + ".", "info");
      return;
    }
    // Arm, and park the tree at once: a child suspends at its own boundary,
    // which is seconds away, while the main turn's boundary can be minutes
    // out (a long generation, a long in-flight tool call). Only the main-turn
    // park stays deferred to the turn's next boundary.
    park.armedPause = true;
    let parked = 0;
    let ephemeral = 0;
    let lost = 0;
    const refused: string[] = [];
    for (const record of manager.listAgents().filter(isTopLevelAgent)) {
      if (record.status !== "running" && record.status !== "queued") continue;
      const refusal = pauseAgentRecord(record, pi, manager);
      if (refusal !== undefined) {
        refused.push(`@${recordName(record)} (${refusal})`);
        continue;
      }
      park.armedPaused.push(record.id);
      parked++;
      // Same accounting as the landing summary: a record with no session file
      // is re-run from scratch by /continue, and one with neither a session nor
      // a respawn recipe is gone on quit. The arm parks it now, so the landing
      // walk no longer sees it — the warning has to be given here.
      if (!record.sessionFile) {
        if (park.respawnSpecFor(record)) ephemeral++;
        else lost++;
      }
    }
    syncPauseManifest(ctx, park, manager, workflowTasks);
    deps.widget?.update();
    deps.fleet?.update();
    const armParts: string[] = [];
    if (parked > 0) armParts.push(`Parked ${parked} agent${parked === 1 ? "" : "s"}`);
    if (ephemeral > 0) armParts.push(`${ephemeral} with no session — /continue re-runs ${ephemeral === 1 ? "it" : "them"} from scratch`);
    if (lost > 0) armParts.push(`${lost} without a persisted session — quitting loses ${lost === 1 ? "it" : "them"}`);
    if (refused.length > 0) armParts.push(`skipped ${refused.join(", ")}`);
    armParts.push("the main turn parks at its next boundary — /pause again to cancel");
    const armed = armParts.join("; ");
    ctx.ui.notify(armed.charAt(0).toUpperCase() + armed.slice(1) + ".", "info");
    return;
  }
  const captured = park.captureSettledResults(ctx, manager, c => syncPauseManifest(c, park, manager, workflowTasks));
  const active = manager.listAgents().filter(isTopLevelAgent)
    .filter(a => a.status === "running" || a.status === "queued");
  const activeWorkflows = workflowTasks
    ? [...workflowTasks.values()].filter(t => t.status === "running")
    : [];
  if (active.length === 0 && activeWorkflows.length === 0 && captured === 0) {
    ctx.ui.notify("No active agents to pause.", "info");
    return;
  }
  let paused = 0;
  let ephemeral = 0;
  let lost = 0;
  const refused: string[] = [];
  for (const record of active) {
    const refusal = pauseAgentRecord(record, pi, manager);
    if (refusal !== undefined) {
      refused.push(`@${recordName(record)} (${refusal})`);
      continue;
    }
    paused++;
    if (!record.sessionFile) {
      if (park.respawnSpecFor(record)) ephemeral++;
      else lost++;
    }
  }
  let pausedWorkflows = 0;
  for (const task of activeWorkflows) {
    if (pauseWorkflowTask(task)) {
      pausedWorkflows++;
    }
  }
  syncPauseManifest(ctx, park, manager, workflowTasks);
  deps.widget?.update();
  deps.fleet?.update();
  const parts: string[] = [];
  if (paused > 0) parts.push(`Paused ${paused} agent${paused === 1 ? "" : "s"}`);
  if (pausedWorkflows > 0) parts.push(`Paused ${pausedWorkflows} workflow run${pausedWorkflows === 1 ? "" : "s"}`);
  if (captured > 0) parts.push(`Captured ${captured} completed result${captured === 1 ? "" : "s"} for /continue`);
  if (ephemeral > 0) parts.push(`${ephemeral} with no session — /continue re-runs ${ephemeral === 1 ? "it" : "them"} from scratch`);
  if (lost > 0) parts.push(`${lost} without a persisted session — quitting loses ${lost === 1 ? "it" : "them"}`);
  if (refused.length > 0) parts.push(`skipped ${refused.join(", ")}`);
  ctx.ui.notify(parts.join("; ") + ".", "info");
}

/** Launch context a nested entry inherits from its (possibly revived) parent. */
interface NestedReviveTarget {
  parentId: string;
  depth: number;
  maxSubagentDepth?: number | undefined;
  rootSessionId?: string | undefined;
  allowedSubagents?: "all" | string[] | undefined;
}

/** Resolve the parent a nested entry belongs to, or say why it cannot be revived now. */
function nestedReviveTarget(
  entry: PausedAgentEntry,
  deps: PauseContinueDeps,
  parentIdMap: Map<string, string> | undefined,
): NestedReviveTarget | "stale" | "failed" {
  if (entry.parentAgentId === undefined) return "failed";
  // A parent revived earlier in this pass has a new id; children follow it.
  const parentId = parentIdMap?.get(entry.parentAgentId) ?? entry.parentAgentId;
  const parent = deps.manager.getRecord(parentId);
  if (!parent || (parent.status !== "running" && parent.status !== "queued" && parent.status !== "paused")) {
    return "stale";
  }
  const maxSubagentDepth = entry.maxSubagentDepth ?? parent.maxSubagentDepth;
  const rootSessionId = entry.rootSessionId ?? parent.rootSessionId;
  const allowedSubagents = getAgentConfig(parent.type)?.allowedSubagents;
  return {
    parentId,
    depth: entry.depth ?? ((parent.depth ?? 1) + 1),
    ...(maxSubagentDepth !== undefined ? { maxSubagentDepth } : {}),
    ...(rootSessionId !== undefined ? { rootSessionId } : {}),
    ...(allowedSubagents !== undefined ? { allowedSubagents } : {}),
  };
}

/** Launch a nested entry under its parent, keeping the nest's depth and allowlist. */
function nestedLaunchOptions(entry: PausedAgentEntry, target: NestedReviveTarget): Record<string, unknown> {
  return {
    description: entry.description,
    reclaim: { id: entry.id },
    isBackground: true,
    bypassQueue: true,
    parentAgentId: target.parentId,
    depth: target.depth,
    ...(target.maxSubagentDepth !== undefined ? { maxSubagentDepth: target.maxSubagentDepth } : {}),
    ...(target.rootSessionId !== undefined ? { rootSessionId: target.rootSessionId } : {}),
    ...(target.allowedSubagents !== undefined ? { allowedSubagents: target.allowedSubagents } : {}),
  };
}

/** A nested entry with no transcript left can only be re-run from its prompt. */
async function respawnNestedEntry(
  ctx: ExtensionContext,
  entry: PausedAgentEntry,
  target: NestedReviveTarget,
  deps: PauseContinueDeps,
  parentIdMap: Map<string, string> | undefined,
): Promise<"respawned" | "failed"> {
  const respawn = entry.respawn;
  if (!respawn) return "failed";
  deps.reloadCustomAgents();
  const dispatch = resolveSpawnType(entry.type);
  if (!dispatch.ok || dispatch.fellBackFrom !== undefined) return "failed";
  let model: unknown;
  if (respawn.model !== undefined) {
    const resolved = deps.resolveModel(respawn.model, ctx.modelRegistry);
    if (typeof resolved === "string") return "failed";
    model = resolved;
  }
  try {
    const id = deps.spawnResolved(deps.pi, ctx, dispatch.type, respawn.prompt, {
      ...nestedLaunchOptions(entry, target),
      ...(model !== undefined ? { model } : {}),
      ...(respawn.thinking !== undefined ? { thinkingLevel: respawn.thinking } : {}),
      ...(respawn.maxTurns !== undefined ? { maxTurns: respawn.maxTurns } : {}),
      ...(respawn.isolated !== undefined ? { isolated: respawn.isolated } : {}),
      ...(respawn.inheritContext !== undefined ? { inheritContext: respawn.inheritContext } : {}),
    });
    parentIdMap?.set(entry.id, id);
    await deps.manager.awaitStartup(id);
    return "respawned";
  } catch {
    return "failed";
  }
}

/** Reopen a nested entry's saved transcript under its parent. */
async function resumeNestedEntry(
  ctx: ExtensionContext,
  entry: PausedAgentEntry,
  target: NestedReviveTarget,
  deps: PauseContinueDeps,
  parentIdMap: Map<string, string> | undefined,
): Promise<"resumed" | "failed"> {
  if (entry.sessionFile === undefined) return "failed";
  deps.reloadCustomAgents();
  const reopen = reopenTarget(entry.type, entry.sessionFile);
  if (!reopen.ok) return "failed";
  try {
    const id = deps.spawnResolved(deps.pi, ctx, reopen.type, undefined, {
      ...nestedLaunchOptions(entry, target),
      resumeSessionFile: reopen.sessionFile,
    });
    parentIdMap?.set(entry.id, id);
    await deps.manager.awaitStartup(id);
    return "resumed";
  } catch {
    return "failed";
  }
}

async function reviveNestedPausedEntry(
  ctx: ExtensionContext,
  entry: PausedAgentEntry,
  deps: PauseContinueDeps,
  parentIdMap: Map<string, string> | undefined,
): Promise<"resumed" | "respawned" | "stale" | "failed"> {
  const target = nestedReviveTarget(entry, deps, parentIdMap);
  if (target === "stale" || target === "failed") return target;
  return entry.sessionFile === undefined
    ? respawnNestedEntry(ctx, entry, target, deps, parentIdMap)
    : resumeNestedEntry(ctx, entry, target, deps, parentIdMap);
}

export async function continuePausedEntry(
  ctx: ExtensionContext,
  entry: PausedAgentEntry,
  deps: PauseContinueDeps,
  parentIdMap?: Map<string, string>,
): Promise<"resumed" | "respawned" | "stale" | "failed"> {
  const { manager } = deps;
  const live = manager.listAgents().find(a => a.id === entry.id);
  if (live) {
    parentIdMap?.set(entry.id, live.id);
    if (live.status !== "paused") return "stale";
    return (await resumeAgentById(ctx, live, deps)) ? "resumed" : "failed";
  }
  if (entry.parentAgentId !== undefined) {
    return reviveNestedPausedEntry(ctx, entry, deps, parentIdMap);
  }
  if (entry.sessionFile === undefined) {
    return (await respawnPausedEntry(ctx, entry, deps, id => parentIdMap?.set(entry.id, id))) ? "respawned" : "failed";
  }
  const tombstone: AgentTombstone = {
    handle: entry.handle ?? entry.id,
    alias: entry.alias,
    id: entry.id,
    type: entry.type,
    description: entry.description,
    sessionFile: entry.sessionFile,
    completedAt: Date.now(),
  };
  return (await reviveTombstoneWithId(ctx, tombstone, undefined, "Continuing", deps, undefined, id => parentIdMap?.set(entry.id, id)))
    ? "resumed"
    : "failed";
}

export async function respawnPausedEntry(
  ctx: ExtensionContext,
  entry: PausedAgentEntry,
  deps: PauseContinueDeps,
  onSpawnedId?: (id: string) => void,
): Promise<boolean> {
  const { pi, manager, spawnResolved, reloadCustomAgents, resolveModel } = deps;
  const respawn = entry.respawn;
  const target = `@${entry.alias ?? entry.handle ?? entry.id}`;
  if (!respawn) return false;
  reloadCustomAgents();
  const dispatch = resolveSpawnType(entry.type);
  if (!dispatch.ok || dispatch.fellBackFrom !== undefined) {
    ctx.ui.notify(`Could not re-run ${target} — the ${entry.type} agent is no longer available.`, "warning");
    return false;
  }
  let model: unknown;
  if (respawn.model !== undefined) {
    const resolved = resolveModel(respawn.model, ctx.modelRegistry);
    if (typeof resolved === "string") {
      ctx.ui.notify(`Could not re-run ${target} — ${resolved}`, "warning");
      return false;
    }
    model = resolved;
  }
  try {
    const id = spawnResolved(pi, ctx, dispatch.type, respawn.prompt, {
      description: entry.description,
      reclaim: { handle: entry.handle ?? entry.id, alias: entry.alias },
      isBackground: true,
      ...(model !== undefined ? { model } : {}),
      ...(respawn.thinking !== undefined ? { thinkingLevel: respawn.thinking } : {}),
      ...(respawn.maxTurns !== undefined ? { maxTurns: respawn.maxTurns } : {}),
      ...(respawn.isolated !== undefined ? { isolated: respawn.isolated } : {}),
      ...(respawn.inheritContext !== undefined ? { inheritContext: respawn.inheritContext } : {}),
    });
    onSpawnedId?.(id);
    await manager.awaitStartup(id);
    ctx.ui.notify(`Re-running ${target} from scratch — the earlier transcript and tool state are gone.`, "info");
    return true;
  } catch (err) {
    ctx.ui.notify(
      `Could not re-run ${target}: ${err instanceof Error ? err.message : String(err)}`,
      "warning",
    );
    return false;
  }
}

export async function continuePausedCommand(
  ctx: ExtensionCommandContext,
  deps: PauseContinueDeps,
): Promise<void> {
  const { pi, manager, park, agentActivity, isShowCostEnabled } = deps;
  const sessionId = ctx.sessionManager?.getSessionId?.();
  if (!sessionId) {
    ctx.ui.notify("No active session.", "warning");
    return;
  }
  // /continue cancels a still-armed main-turn park: the user asked to resume,
  // so the boundary the arm is waiting for must land nothing later. The rows
  // the arm wrote are resumed by the normal flow below.
  if (park.armedPause) {
    park.armedPause = false;
    park.armedPaused = [];
  }
  const store = new PauseStore(resolvePauseManifestPath(ctx.cwd, sessionId));
  const entries = store.list();
  const mainTurn = store.getMainTurn();
  const workflowEntries = store.listWorkflows();
  const livePausedWorkflows = deps.workflowTasks
    ? [...deps.workflowTasks.values()].filter(t => t.status === "paused")
    : [];

  if (
    entries.length === 0 &&
    !mainTurn?.parked &&
    workflowEntries.length === 0 &&
    livePausedWorkflows.length === 0
  ) {
    ctx.ui.notify("Nothing paused in this session.", "info");
    return;
  }

  const deliverable: PausedAgentEntry[] = [];
  const revivable: PausedAgentEntry[] = [];
  for (const entry of entries) {
    if (entry.parentAgentId !== undefined) {
      revivable.push(entry);
      continue;
    }
    if (park.capturedSettled.has(entry.id)) {
      if (manager.getRecord(entry.id)?.resultConsumed === true) {
        park.capturedSettled.delete(entry.id);
        continue;
      }
      deliverable.push(entry);
      continue;
    }
    if (!manager.getRecord(entry.id) && entry.sessionFile !== undefined && finalReportFromSessionFile(entry.sessionFile, { quiet: true }) !== undefined) {
      deliverable.push(entry);
      continue;
    }
    revivable.push(entry);
  }
  revivable.sort((a, b) => (a.depth ?? 1) - (b.depth ?? 1));

  let delivered = 0;
  const undelivered: PausedAgentEntry[] = [];
  for (const entry of deliverable) {
    const live = manager.getRecord(entry.id);
    const report = live
      ? (live.result ?? live.error ?? "")
      : entry.sessionFile === undefined
        ? undefined
        : finalReportFromSessionFile(entry.sessionFile);
    if (!live && report === undefined) {
      undelivered.push(entry);
      continue;
    }
    try {
      park.deliverCapturedResult(entry, live, report ?? "", pi, isShowCostEnabled(), agentActivity);
      if (live) live.resultConsumed = true;
      park.capturedSettled.delete(entry.id);
      delivered++;
    } catch {
      undelivered.push(entry);
    }
  }

  let continuedMain = false;
  if (park.parkedMain) {
    park.openMainTurnGate();
    store.setMainTurn(undefined);
    continuedMain = true;
    park.flushHeldNudges();
  } else if (mainTurn?.parked) {
    if (park.claimLive(mainTurn.claim)) {
      notifySafely(
        ctx,
        `Another pi window holds the claim on the parked main turn (pid ${mainTurn.claim.pid}) — continue there, or wait for it to exit.`,
        "warning",
      );
      return;
    }

    const lock = new MainTurnLock(resolvePauseManifestPath(ctx.cwd, sessionId));
    let parkedTurn: ParkedMainTurnResult | undefined;
    try {
      const outcome = await withMainTurnLock(lock, async () => {
        store.setMainTurn({ ...mainTurn, claim: { pid: process.pid, at: new Date().toISOString() } });
        try {
          const result = await continueParkedMainTurn(ctx, store, revivable, deps);
          parkedTurn = result;
          if (!result.ok) resetManifestMainTurnClaim(store);
          return result;
        } catch (error) {
          try {
            resetManifestMainTurnClaim(store);
          } catch (resetError) {
            throw new AggregateError(
              [error, resetError],
              "Parked main-turn continuation failed and its manifest claim could not be reset",
            );
          }
          throw error;
        }
      });

      if (outcome.status === "busy") {
        notifySafely(
          ctx,
          `Another pi window is continuing this parked main turn (pid ${outcome.ownerPid}) — continue there, or retry after it exits.`,
          "warning",
        );
        return;
      }
      if (outcome.status === "unreadable") {
        notifySafely(
          ctx,
          `The parked main-turn lock at ${outcome.path} is unreadable. Retry /continue; if it stays unreadable, confirm its recorded pid is gone, remove that file, and retry.`,
          "warning",
        );
        return;
      }
      if (outcome.releaseError !== undefined) {
        // The continuation completed. A lock that could not be removed is
        // recovery debt, not a failed turn; warn and keep the success result.
        notifySafely(
          ctx,
          `The parked main-turn lock at ${lock.path} could not be removed: ${outcome.releaseError instanceof Error ? outcome.releaseError.message : String(outcome.releaseError)}. Remove that file after this command finishes.`,
          "warning",
        );
      }
      if (outcome.value.ok || outcome.value.adopted) return;
    } catch (error) {
      notifySafely(
        ctx,
        `Could not continue the parked main turn: ${error instanceof Error ? error.message : String(error)}`,
        "warning",
      );
      // If the session was already replaced, `ctx` is stale and the rows were
      // already handled in the new session. Falling through would revive them
      // a second time through the dead context.
      if (parkedTurn?.adopted) return;
    }
    continuedMain = false;
    notifySafely(ctx, "Continuing the subagents only — the main turn could not be continued.", "warning");
  }

  let resumed = 0;
  let respawned = 0;
  let stale = 0;
  let failedRevive = 0;
  let failedRespawn = 0;
  const failed: PausedAgentEntry[] = [];
  const parentIdMap = new Map<string, string>();
  for (const entry of revivable) {
    const outcome = await continuePausedEntry(ctx, entry, deps, parentIdMap);
    if (entry.parentAgentId !== undefined) {
      if (outcome === "failed") {
        failed.push(entry);
        if (entry.sessionFile === undefined) failedRespawn++;
        else failedRevive++;
      }
      continue;
    }
    if (outcome === "resumed") resumed++;
    else if (outcome === "respawned") respawned++;
    else if (outcome === "stale") stale++;
    else {
      failed.push(entry);
      if (entry.sessionFile === undefined) failedRespawn++;
      else failedRevive++;
    }
  }
  store.replace([...failed, ...undelivered]);

  let resumedWorkflows = 0;
  let failedWorkflows = 0;
  const remainingWorkflows: PausedWorkflowEntry[] = [];
  const handledWorkflowIds = new Set<string>();

  for (const task of livePausedWorkflows) {
    if (resumeWorkflowTask(task)) {
      resumedWorkflows++;
      handledWorkflowIds.add(task.id);
    } else {
      failedWorkflows++;
    }
  }

  for (const entry of workflowEntries) {
    if (handledWorkflowIds.has(entry.id)) {
      continue;
    }
    const live = deps.workflowTasks?.get(entry.id);
    if (live) {
      if (live.status === "paused") {
        if (resumeWorkflowTask(live)) {
          resumedWorkflows++;
          handledWorkflowIds.add(entry.id);
        } else {
          failedWorkflows++;
          remainingWorkflows.push(entry);
        }
      }
      continue;
    }
    if (deps.relaunchWorkflow) {
      const ok = await deps.relaunchWorkflow(ctx, entry);
      if (ok) {
        resumedWorkflows++;
        handledWorkflowIds.add(entry.id);
      } else {
        failedWorkflows++;
        remainingWorkflows.push(entry);
      }
    } else {
      failedWorkflows++;
      remainingWorkflows.push(entry);
    }
  }
  store.replaceWorkflows(remainingWorkflows);
  deps.widget?.update();
  deps.fleet?.update();

  const parts: string[] = [];
  if (continuedMain) parts.push("Continued the parked main turn");
  if (resumed > 0) parts.push(`Continued ${resumed} agent${resumed === 1 ? "" : "s"}`);
  if (resumedWorkflows > 0) parts.push(`Continued ${resumedWorkflows} workflow run${resumedWorkflows === 1 ? "" : "s"}`);
  if (respawned > 0) parts.push(`${respawned} re-ran from scratch (transcript not restored)`);
  if (stale > 0) parts.push(`${stale} already handled`);
  if (delivered > 0) parts.push(`Delivered ${delivered} captured agent result${delivered === 1 ? "" : "s"}`);
  if (failedRevive > 0) parts.push(`${failedRevive} could not be revived (kept in the manifest)`);
  if (failedRespawn > 0) parts.push(`${failedRespawn} could not be re-run (kept in the manifest)`);
  if (failedWorkflows > 0) parts.push(`${failedWorkflows} workflow run${failedWorkflows === 1 ? "" : "s"} could not be continued (kept in the manifest)`);
  if (undelivered.length > 0) parts.push(`${undelivered.length} result${undelivered.length === 1 ? "" : "s"} could not be delivered (kept in the manifest)`);
  if (parts.length === 0) parts.push("Nothing left to continue");
  notifySafely(ctx, parts.join("; ") + ".", !continuedMain && resumed === 0 && resumedWorkflows === 0 && respawned === 0 && delivered === 0 && (failed.length > 0 || failedWorkflows > 0) ? "warning" : "info");
}

export async function continueParkedMainTurn(
  ctx: ExtensionCommandContext,
  store: PauseStore,
  entries: PausedAgentEntry[],
  deps: PauseContinueDeps,
): Promise<ParkedMainTurnResult> {
  const { park } = deps;
  let adopted = false;
  const sessionFile = ctx.sessionManager?.getSessionFile?.();
  if (!sessionFile) {
    ctx.ui.notify("Could not continue the parked main turn — the session file is unknown.", "warning");
    return { ok: false, adopted };
  }
  try {
    const current = ctx.sessionManager;
    // Pass the session directory explicitly: since pi 1.8.0, `open()` without it
    // derives new sessions (/new, /fork, /clone) from the session's cwd default
    // instead of the opened file's folder.
    const sessionManager = current instanceof SessionManager
      ? current
      : SessionManager.open(sessionFile, current?.getSessionDir?.());
    const cwd = sessionManager.getCwd();
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: ctx.isProjectTrusted?.() ?? true });
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [shadowToolsFactory],
    });
    await runInChildSessionContext(() => loader.reload());
    const { session } = await createAgentSession({
      sessionManager,
      cwd,
      agentDir,
      settingsManager,
      resourceLoader: loader,
      model: ctx.model,
      thinkingLevel: ctx.thinkingLevel,
      scopedModels: ctx.scopedModels ? [...ctx.scopedModels] : undefined,
    });
    // Keep the active registry's custom providers and virtual-model routing.
    session.agent.streamFunction = (model, context, options) => ctx.modelRegistry.streamSimple(model, context, options);
    const result = await continueSessionBare(session);
    if (result.continuationError) {
      ctx.ui.notify(`The parked main turn was healed, but its continuation failed: ${result.continuationError}`, "warning");
    } else if (result.alreadyComplete) {
      ctx.ui.notify("The parked main turn was already complete.", "info");
    } else {
      ctx.ui.notify("Continuing the parked main turn — pi reloads the session when it finishes.", "info");
    }
    const failed: PausedAgentEntry[] = [];
    park.mainTurnSwitchInProgress = true;
    try {
      await ctx.switchSession(sessionFile, {
        withSession: async fresh => {
          adopted = true;
          const runCtx = fresh ?? ctx;
          const notify = (message: string, level: "info" | "warning") => {
            try {
              runCtx.ui.notify(message, level);
            } catch {
              /* stale ctx after replacement */
            }
          };
          const freshRegistry = (globalThis as any)[MANAGER_KEY] as {
            revivePausedEntry?: (c: ExtensionContext, e: PausedAgentEntry, parentIdMap?: Map<string, string>) => Promise<"resumed" | "respawned" | "stale" | "failed">;
            relaunchPausedWorkflow?: (c: ExtensionContext, e: PausedWorkflowEntry) => Promise<boolean>;
          } | undefined;
          const revive = freshRegistry?.revivePausedEntry ?? (fresh ? undefined : (c: ExtensionContext, e: PausedAgentEntry, parentIdMap?: Map<string, string>) => continuePausedEntry(c, e, deps, parentIdMap));
          if (!revive) {
            notify("Could not revive the parked agents — pi-subagents-hub is not active in the resumed session.", "warning");
            for (const entry of entries) failed.push(entry);
          } else {
            const parentIdMap = new Map<string, string>();
            for (const entry of entries) {
              let outcome: "resumed" | "respawned" | "stale" | "failed" = "failed";
              try {
                outcome = await revive(runCtx, entry, parentIdMap);
              } catch (err) {
                notify(`Could not revive a parked agent: ${err instanceof Error ? err.message : String(err)}`, "warning");
              }
              if (outcome !== "resumed" && outcome !== "respawned" && !(entry.parentAgentId !== undefined && outcome === "stale")) {
                failed.push(entry);
              }
            }
          }
          const relaunchWf = freshRegistry?.relaunchPausedWorkflow ?? (fresh ? undefined : (c: ExtensionContext, e: PausedWorkflowEntry) => deps.relaunchWorkflow ? deps.relaunchWorkflow(c, e) : Promise.resolve(false));
          const workflowEntries = store.listWorkflows();
          const failedWorkflows: PausedWorkflowEntry[] = [];
          if (!relaunchWf && workflowEntries.length > 0) {
            notify("Could not continue the workflow runs — pi-subagents-hub is not active in the resumed session.", "warning");
            for (const wf of workflowEntries) failedWorkflows.push(wf);
          } else {
            for (const wf of workflowEntries) {
              let ok = false;
              try {
                ok = (await relaunchWf?.(runCtx, wf)) ?? false;
              } catch (err) {
                notify(`Could not continue workflow run: ${err instanceof Error ? err.message : String(err)}`, "warning");
              }
              if (!ok) failedWorkflows.push(wf);
            }
          }
          store.setMainTurn(undefined);
          store.replaceBoth(failed, failedWorkflows);
        },
      });
    } finally {
      park.mainTurnSwitchInProgress = false;
    }
    if (!adopted) {
      resetManifestMainTurnClaim(store);
      notifySafely(ctx, "The parked main turn could not be adopted in this host — continuing the subagents only.", "warning");
      return { ok: false, adopted };
    }
    return { ok: true, adopted };
  } catch (err) {
    notifySafely(
      ctx,
      `Could not continue the parked main turn: ${err instanceof Error ? err.message : String(err)}`,
      "warning",
    );
    return { ok: false, adopted };
  }
}

async function reviveTombstoneWithId(
  ctx: ExtensionContext,
  entry: AgentTombstone,
  prompt: string | undefined,
  verb: string,
  deps: PauseContinueDeps,
  targetName?: string,
  onSpawnedId?: (id: string) => void,
): Promise<boolean> {
  const { manager, reloadCustomAgents, spawnResolved } = deps;
  const target = `@${targetName ?? ((!entry.autoNamed && entry.alias) ? entry.alias : (entry.handle ?? entry.alias))}`;

  reloadCustomAgents();
  const reopen = reopenTarget(entry.type, entry.sessionFile, entry.worktreeLost);
  if (!reopen.ok) {
    // A session that is gone can only ever fail, so its row goes with it; an
    // unavailable agent stays, since re-enabling it makes the handle work
    // again.
    if (reopen.gone) manager.dropTombstone(entry.handle);
    ctx.ui.notify(`Could not resume ${target} — ${reopen.reason}.`, "warning");
    return false;
  }

  try {
    const id = spawnResolved(deps.pi, ctx, reopen.type, prompt, {
      description: entry.description,
      reclaim: { handle: entry.handle, alias: entry.alias },
      resumeSessionFile: entry.sessionFile,
      isBackground: true,
    });
    onSpawnedId?.(id);
    await manager.awaitStartup(id);
    ctx.ui.notify(`${verb} ${target}`, "info");
    return true;
  } catch (err) {
    ctx.ui.notify(
      `Could not resume ${target}: ${err instanceof Error ? err.message : String(err)}`,
      "warning",
    );
    return false;
  }
}

export async function reviveTombstone(
  ctx: ExtensionContext,
  entry: AgentTombstone,
  prompt: string | undefined,
  verb: string,
  deps: PauseContinueDeps,
  targetName?: string,
): Promise<boolean> {
  return reviveTombstoneWithId(ctx, entry, prompt, verb, deps, targetName);
}
