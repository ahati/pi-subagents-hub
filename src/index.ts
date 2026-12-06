/**
 * pi-subagents-hub — A pi extension providing Claude Code-style autonomous sub-agents.
 *
 * Tools:
 *   Agent             — LLM-callable: spawn a sub-agent
 *   get_subagent_result  — LLM-callable: check background agent status/result
 *   steer_subagent       — LLM-callable: send a steering message to a running agent
 *
 * Commands:
 *   /agents                 — Interactive agent management menu
 */

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ToolExposure,
} from "@earendil-works/pi-coding-agent";
import type { ScrollViewScrollbar } from "@earendil-works/pi-tui";
import { isTopLevelAgent } from "./agent-manager.js";
import {
  getDefaultMaxTurns,
  getHeadlessWaitMinutes,
  normalizeMaxTurns,
  resolveEffectiveMaxTurns,
  setDefaultMaxTurns,
  setGraceTurns,
  setHeadlessWaitMinutes,
  setRememberAgents,
  setUncutPromptProviders,
} from "./agent-runner.js";
import {
  formatToolsSuffix,
  getAgentConfig,
  getToolDescriptionMode,
  registerAgents,
  resolveSpawnType,
  setDefaultsDisabled,
  setFallbackSubagent,
  setToolDescriptionMode,
} from "./agent-types.js";
import { setCacheRetention } from "./cache-retention.js";
import { inChildSessionContext } from "./child-context.js";
import {
  type AgentsMenuDeps,
  pauseAgentsCommand,
  resumeAgentsCommand,
  reviveAgentsCommand,
  showAgentsMenu,
} from "./commands/agents-menu.js";
import {
  continuePausedCommand,
  continuePausedEntry,
  type PauseContinueDeps,
  pauseAgentAndSync,
  pauseAgentRecord,
  pauseAllCommand,
  resumeAgentById,
  resumePausedChildren,
  syncPauseManifest,
} from "./commands/pause-continue.js";
import { ParkGateController } from "./commands/pause-state.js";
import {
  type SettingsMenuDeps,
  showSettings,
} from "./commands/settings-menu.js";
import { CompletionOutbox } from "./completion-outbox.js";
import { loadCustomAgents } from "./custom-agents.js";
import { createManagerSetup } from "./entry/manager-setup.js";
import {
  registerMentionInputHook,
  registerMentionProvider,
} from "./entry/mentions-hook.js";
import {
  createActivityTracker,
  FOREIGN_WORKFLOW_TOOL_NAMES,
  registerSubagentRenderers,
  renderRunningAgentStatus,
  WORKFLOW_ENTRY_TYPE,
  WORKFLOW_FILE_FLAG,
  type WorkflowEntryData,
  workflowEntryData,
} from "./entry/renderers.js";
import {
  createHandoffWatcher,
  registerSessionLifecycle,
} from "./entry/session-lifecycle.js";
import { resolveModel } from "./model-resolver.js";
import { setScopeModelsEnabled } from "./model-scope.js";
import {
  setMaxSubagentDepth,
} from "./nested-tools.js";
import {
  setOutputTranscriptDefault,
} from "./output-file.js";
import {
  seedProjectTrust,
  setPackageAgentsGate,
  setPackageWorkflowsGate,
} from "./package-resources.js";
import { SubagentScheduler, setLongTimeout } from "./schedule.js";
import {
  applyAndEmitLoaded,
  loadSettings,
  type SettingsAppliers,
} from "./settings.js";
import { createAgentTool } from "./tools/agent-tool.js";
import {
  createAnswerTool,
  createGetResultTool,
  createSteerTool,
  registerToolReportingUsage,
  withUsageReporting,
} from "./tools/inspect-tools.js";
import {
  createWorkflowTool,
  fleetWorkflows,
  relaunchWorkflowFromEntry,
  resolveWorkflowCollisions,
  runWorkflowFlag,
} from "./tools/workflow-tool.js";
import type {
  AgentMentionMode,
  AgentRecord,
  JoinMode,
  NotificationDetails,
  UIStyle,
  ViewerStyle,
} from "./types.js";
import {
  type AgentActivity,
  AgentWidget,
} from "./ui/agent-widget.js";
import { FleetList } from "./ui/fleet-list.js";
import {
  openWorkflowFromFleet,
  type WorkflowMenuDeps,
} from "./ui/workflow-menu.js";
import { PendingUsagePool } from "./usage.js";
import {
  pauseWorkflowTask,
  resumeWorkflowTask,
  type WorkflowTask,
} from "./workflow/task.js";
import { getWorkflowReference, setWorkflowReference } from "./workflow/tool-description.js";
import {
  isWorktreeIsolationEnabled,
  setWorktreeIsolationEnabled,
  setWorktreeTimeoutSeconds,
} from "./worktree.js";

export {
  createActivityTracker,
  FOREIGN_WORKFLOW_TOOL_NAMES,
  formatToolsSuffix,
  renderRunningAgentStatus,
  WORKFLOW_ENTRY_TYPE,
  WORKFLOW_FILE_FLAG,
  type WorkflowEntryData,
  workflowEntryData,
};

export default function (pi: ExtensionAPI) {
  if (inChildSessionContext()) return;

  /**
   * The active session's context. Config discovery and settings follow its
   * `cwd`, not `process.cwd`: a session resumed from another directory keeps
   * its own project, and pi does not chdir to match it.
   */
  let currentCtx: ExtensionContext | undefined;
  const configCwd = (): string => currentCtx?.cwd ?? process.cwd();

  registerSubagentRenderers(pi, () => showCost);

  pi.registerFlag(WORKFLOW_FILE_FLAG, {
    type: "string",
    description:
      `Run a workflow script at startup: --${WORKFLOW_FILE_FLAG}=<path>. ` +
      "Use the `=` form — the space form consumes the next argument, which would swallow a following prompt.",
  });

  const bootSettings = loadSettings(process.cwd());
  let strictAgentFiles = bootSettings.strictAgentFiles === true;
  /**
   * Read once, like `schedulingEnabled`'s schema gating: a tool spec is fixed
   * once pi has it, so changing this applies on the next session. Defaulting to
   * `direct` keeps every existing installation unaffected.
   */
  const toolExposure: ToolExposure = bootSettings.toolExposure === "deferred" ? "deferred" : "direct";

  setPackageAgentsGate(bootSettings.packageAgents);
  setPackageWorkflowsGate(bootSettings.packageWorkflows);
  seedProjectTrust(process.cwd());

  const reloadCustomAgents = (strict = false, cwd: string = configCwd()) => {
    const userAgents = loadCustomAgents(cwd, strict);
    registerAgents(userAgents);
  };

  reloadCustomAgents(strictAgentFiles);

  const agentActivity = new Map<string, AgentActivity>();

  let reportUsage = false;
  function isReportUsageEnabled(): boolean { return reportUsage; }
  function setReportUsage(b: boolean): void {
    reportUsage = b;
    if (!b) pendingUsage.drain();
  }

  let showCost = false;
  function isShowCostEnabled(): boolean { return showCost; }
  function setShowCost(b: boolean): void { showCost = b; widget.update(); fleet.update(); }

  /** Name the model and thinking level on the widget's running rows and the fleet rows. */
  let showModel = false;
  function isShowModelEnabled(): boolean { return showModel; }
  function setShowModel(b: boolean): void { showModel = b; widget.update(); fleet.update(); }

  const pendingUsage = new PendingUsagePool();
  const park = new ParkGateController();

  const outbox = new CompletionOutbox(
    (message) => park.holdWhileParked(() => pi.sendMessage<NotificationDetails>({
      customType: "subagent-notification",
      content: message.content,
      display: true,
      details: message.details,
    }, { deliverAs: "steer", triggerTurn: true })),
    () => currentCtx?.signal !== undefined,
  );
  // /continue owns delivery for captured results; drop the pending completion
  // so an agent paused inside the outbox hold does not notify twice.
  park.setCompletionCanceller(id => outbox.cancel(id));

  let defaultJoinMode: JoinMode = 'smart';
  function getDefaultJoinMode(): JoinMode { return defaultJoinMode; }
  function setDefaultJoinMode(mode: JoinMode) { defaultJoinMode = mode; }

  let turnGroupSpawns: string[] = [];
  let turnGroupCounter = 0;

  function joinTurnGroup(id: string, joinMode: JoinMode | undefined) {
    if (joinMode === 'group' && currentCtx?.signal !== undefined) turnGroupSpawns.push(id);
  }

  let widget!: AgentWidget;
  let fleet!: FleetList;

  const {
    manager,
    groupJoin,
    sendIndividualNudge,
    startBackgroundResume,
  } = createManagerSetup({
    pi,
    park,
    agentActivity,
    getWidget: () => widget,
    getFleet: () => fleet,
    outbox,
    pendingUsage,
    isReportUsageEnabled,
    isShowCostEnabled,
    getDefaultJoinMode,
    getCurrentCtx: () => currentCtx,
    getTurnGroupSpawns: () => turnGroupSpawns,
    joinTurnGroup,
  });

  const MANAGER_KEY = Symbol.for("pi-subagents:manager");

  const spawnResolved = (piRef: any, ctxRef: any, type: string, prompt: string | undefined, options: any) => {
    // The spawning session's project decides which agent files are in play —
    // this repo's `configCwd` for the Agent tool, the caller's for RPC.
    reloadCustomAgents(false, ctxRef?.cwd ?? configCwd());
    const dispatch = resolveSpawnType(type);
    if (!dispatch.ok) throw new Error(dispatch.message);
    const { state, callbacks } = createActivityTracker(resolveEffectiveMaxTurns(dispatch.type, options?.maxTurns));
    const origOnSessionCreated = options?.onSessionCreated;
    const onSessionCreated = (session: any) => {
      origOnSessionCreated?.(session);
      fleet.ensureTimer();
      fleet.update();
    };
    const id = manager.spawn(piRef, ctxRef, dispatch.type, prompt, { ...options, ...callbacks, onSessionCreated });
    agentActivity.set(id, state);
    return id;
  };

  const spawnTopLevel = (piRef: any, ctxRef: any, type: string, prompt: string, options: any) => {
    const safeOptions = { ...(options ?? {}) };
    delete safeOptions.parentAgentId;
    delete safeOptions.workflowId;
    delete safeOptions.depth;
    delete safeOptions.maxSubagentDepth;
    delete safeOptions.configCwd;
    delete safeOptions.rootSessionId;
    delete safeOptions.resumeSessionFile;
    delete safeOptions.reclaim;
    delete safeOptions.blocking;
    return spawnResolved(piRef, ctxRef, type, prompt, safeOptions);
  };

  const resolveAgentRef = (ref: string): AgentRecord | undefined => {
    const byId = manager.getRecord(ref);
    if (byId) return byId;
    const clean = ref.replace(/^@/, "");
    const resolved = manager.resolveMention(clean);
    return resolved?.kind === "live" ? resolved.record : undefined;
  };

  const registryEntry = {
    waitForAll: () => manager.waitForAll(),
    hasRunning: () => manager.hasRunning(),
    spawn: spawnTopLevel,
    getRecord: (id: string) => {
      const record = resolveAgentRef(id);
      return record !== undefined && isTopLevelAgent(record) ? record : undefined;
    },
    revivePausedEntry: (ctx: ExtensionContext, entry: any, parentIdMap?: Map<string, string>) =>
      continuePausedEntry(ctx, entry, pauseDeps, parentIdMap),
    relaunchPausedWorkflow: (ctx: ExtensionContext, entry: any) =>
      pauseDeps.relaunchWorkflow ? pauseDeps.relaunchWorkflow(ctx, entry) : Promise.resolve(false),
    manager,
  };
  const ownsManagerRegistry = (globalThis as any)[MANAGER_KEY] === undefined;
  if (ownsManagerRegistry) {
    (globalThis as any)[MANAGER_KEY] = registryEntry;
  }

  const scheduler = new SubagentScheduler();

  let uiStyle: UIStyle = bootSettings.uiStyle ?? "pi";
  function getUIStyle(): UIStyle { return uiStyle; }
  function setUIStyle(s: UIStyle): void { uiStyle = s; widget.update(); fleet.update(); }

  let viewerStyle: ViewerStyle = bootSettings.viewerStyle ?? "chat";
  function getViewerStyle(): ViewerStyle { return viewerStyle; }
  function setViewerStyle(s: ViewerStyle): void { viewerStyle = s; fleet.update(); }

  widget = new AgentWidget(manager, agentActivity, isShowCostEnabled, isShowModelEnabled, getUIStyle);

  const foregroundHandoffs = new Map<string, () => void>();
  const handoff = createHandoffWatcher(pi, manager, foregroundHandoffs, widget, () => fleet);

  function getFullscreenScrollbar(): ScrollViewScrollbar {
    const mode = pi.getSettings().fullscreenScrollbar;
    return mode === "always" || mode === "hidden" ? mode : "auto";
  }

  fleet = new FleetList(
    manager,
    agentActivity,
    isShowCostEnabled,
    getFullscreenScrollbar,
    handoff.backgroundActionFor,
    getUIStyle,
    getViewerStyle,
    isShowModelEnabled,
  );

  fleet.setLifecycleActions({
    pause: (id) => {
      const record = manager.getRecord(id);
      return record ? pauseAgentAndSync(currentCtx, record, pauseDeps) : "no such agent";
    },
    resume: (id) => {
      const record = manager.getRecord(id);
      const ctx = currentCtx;
      if (!record || !ctx) return false;
      void resumeAgentById(ctx, record, pauseDeps);
      return true;
    },
  });

  let fleetViewEnabled = true;
  function isFleetViewEnabled(): boolean { return fleetViewEnabled; }
  function setFleetViewEnabled(b: boolean): void { fleetViewEnabled = b; fleet.setEnabled(b); }

  let agentMentionMode: AgentMentionMode = "model";
  function getAgentMentionMode(): AgentMentionMode { return agentMentionMode; }
  function setAgentMentionMode(mode: AgentMentionMode): void { agentMentionMode = mode; }
  function isAgentMentionsEnabled(): boolean { return agentMentionMode !== "off"; }

  let backgroundByDefault = true;
  function getBackgroundByDefault(): boolean { return backgroundByDefault; }
  function setBackgroundByDefault(b: boolean) { backgroundByDefault = b; }

  let schedulingEnabled = true;
  function isSchedulingEnabled(): boolean { return schedulingEnabled; }
  function setSchedulingEnabled(b: boolean) { schedulingEnabled = b; }

  let workflowsEnabled = true;
  let workflowsPinned = false;
  function isWorkflowsEnabled(): boolean { return workflowsEnabled; }
  function isWorkflowsPinned(): boolean { return workflowsPinned; }
  function setWorkflowsEnabled(b: boolean) {
    workflowsEnabled = b;
    workflowsPinned = true;
  }

  function setDisableDefaultAgents(b: boolean): void {
    setDefaultsDisabled(b);
    reloadCustomAgents();
  }

  function registerTurnGroup() {
    const ids = turnGroupSpawns;
    turnGroupSpawns = [];
    if (ids.length < 2) {
      const record = ids.length === 1 ? manager.getRecord(ids[0]) : undefined;
      if (record?.completedAt != null && !record.resultConsumed) sendIndividualNudge(record);
      return;
    }
    const groupId = `turn-${++turnGroupCounter}`;
    groupJoin.registerGroup(groupId, ids);
    for (const id of ids) {
      const record = manager.getRecord(id);
      if (!record) continue;
      record.groupId = groupId;
      if (record.completedAt != null && !record.resultConsumed) {
        groupJoin.onAgentComplete(record);
      }
    }
  }

  function resumeTurnLimit(record: AgentRecord, explicit?: number): number | undefined {
    return normalizeMaxTurns(getAgentConfig(record.type)?.maxTurns ?? explicit ?? record.invocation?.maxTurns ?? getDefaultMaxTurns());
  }

  const settingsAppliers: SettingsAppliers = {
    setMaxConcurrent: (n) => manager.setMaxConcurrent(n),
    setMaxConcurrentForeground: (n) => manager.setMaxConcurrentForeground(n),
    setMaxConcurrentNested: (n) => manager.setMaxConcurrentNested(n),
    setDefaultMaxTurns,
    setGraceTurns,
    setHeadlessWaitMinutes,
    setDefaultJoinMode,
    setBackgroundByDefault,
    setSchedulingEnabled,
    setScopeModels: setScopeModelsEnabled,
    setStrictAgentFiles: (b) => { strictAgentFiles = b; },
    setDisableDefaultAgents,
    setToolDescriptionMode,
    setWorkflowReference,
    setFleetView: setFleetViewEnabled,
    setAgentMentions: setAgentMentionMode,
    setRememberAgents,
    setCacheRetention,
    setOutputTranscript: setOutputTranscriptDefault,
    setWorktreeIsolation: setWorktreeIsolationEnabled,
    setWorktreeTimeoutSeconds,
    setWorkflowsEnabled,
    setMaxSubagentDepth,
    setFallbackSubagent,
    setReportUsage,
    setShowCost,
    setShowModel,
    setPackageAgents: setPackageAgentsGate,
    setPackageWorkflows: setPackageWorkflowsGate,
    setUncutPromptProviders,
    setUIStyle,
    setViewerStyle,
  };
  const emitSettings = (event: string, payload: unknown) => pi.events.emit(event, payload);

  applyAndEmitLoaded(settingsAppliers, emitSettings);

  const workflowTasks = new Map<string, WorkflowTask>();
  /**
   * Detached runs until each has settled AND handed its result to the outbox —
   * what a headless parent's drain waits on. `workflowTasks` keeps finished
   * runs for their cards, and between stages a run has no agent in the manager,
   * so neither can say whether a run is still going.
   */
  const workflowRuns = new Set<Promise<void>>();
  function trackWorkflowRun(run: Promise<void>): void {
    workflowRuns.add(run);
    void run.finally(() => workflowRuns.delete(run));
  }

  const pauseDeps: PauseContinueDeps = {
    pi,
    manager,
    park,
    agentActivity,
    widget,
    fleet,
    startBackgroundResume,
    spawnResolved,
    reloadCustomAgents: () => reloadCustomAgents(),
    resolveModel: (m, r) => resolveModel(m, r),
    isShowCostEnabled,
    workflowTasks,
    relaunchWorkflow: (ctx, entry) =>
      relaunchWorkflowFromEntry({
        pi,
        ctx,
        manager,
        agentActivity,
        workflowTasks,
        widget,
        fleet,
        outbox,
        reloadCustomAgents: () => reloadCustomAgents(),
        entry,
      }),
  };

  const agentTool = createAgentTool({
    pi,
    manager,
    agentActivity,
    widget,
    fleet,
    scheduler,
    foregroundHandoffs,
    reloadCustomAgents: () => reloadCustomAgents(),
    getBackgroundByDefault,
    isSchedulingEnabled,
    isWorktreeIsolationEnabled,
    isShowCostEnabled,
    getToolDescriptionMode,
    getDefaultJoinMode,
    resumeTurnLimit,
    startBackgroundResume,
    joinTurnGroup,
    resolveAgentRef,
    onPausedStateChanged: async (ctx, parent) => {
      if (parent) await resumePausedChildren(ctx, parent, pauseDeps);
    },
  });

  const registeredAgentTool = withUsageReporting({ ...agentTool, exposure: toolExposure }, () => reportUsage, pendingUsage);
  pi.registerTool(registeredAgentTool);

  const workflowTool = createWorkflowTool({
    pi,
    manager,
    workflowTasks,
    widget,
    fleet,
    outbox,
    agentActivity,
    isWorkflowsEnabled,
    isWorkflowsPinned,
    setWorkflowsDisabledByCollision: () => {
      workflowsEnabled = false;
      widget.update();
      fleet.update();
    },
    isWorktreeIsolationEnabled,
    isSchedulingEnabled,
    reloadCustomAgents: () => reloadCustomAgents(),
    trackRun: trackWorkflowRun,
  });

  if (isWorkflowsEnabled()) pi.registerTool({ ...workflowTool, exposure: toolExposure });

  // `deferred` has no fallback activation path of its own: `tool_search` is the
  // only way to reach a deferred tool. Checked at session_start, not at load,
  // because built-in extensions are not guaranteed to have registered yet. Best
  // effort: a `tool_search` that loads later in the same session is not
  // re-checked, which is why this warns instead of failing the session.
  if (toolExposure === "deferred") {
    pi.on("session_start", () => {
      if (pi.getAllTools().some(tool => tool.name === "tool_search")) return;
      console.warn(
        '[pi-subagents-hub] toolExposure is "deferred" but tool_search is not active — this extension\'s tools are unreachable this session. ' +
          'Enable it with `"defaultTools": ["+tool_search"]` in pi\'s settings, or set toolExposure back to "direct".',
      );
    });
  }

  // ---- Headless drain (print / JSON mode) ----
  // Nothing follows a headless parent's run: pi prints its last message and
  // disposes the session, and `session_shutdown` stops whatever is still
  // running. So the run's last boundary waits for background work and returns
  // the completions as an entry that continues the run — the model reacts in a
  // turn of its own, as with Claude Code's `-p`. TUI and RPC keep the session
  // open, so their completions start a turn through the outbox as usual.
  const isHeadless = (ctx: ExtensionContext) => ctx.mode === "print" || ctx.mode === "json";
  const hasBackgroundWork = () => manager.hasRunning() || workflowRuns.size > 0;
  const allBackgroundWorkSettled = () => Promise.allSettled([manager.waitForAll(), ...workflowRuns]);
  /** A `-p` with no prompt never starts a run, so nothing can drain into one. */
  let runStarted = false;
  /** Set at session_shutdown, which stops every workflow; one settling afterwards has no session to report to. */
  let sessionEnded = false;
  function describeBackgroundWork(): string {
    const agents = manager.listAgents()
      .filter(r => isTopLevelAgent(r) && (r.status === "running" || r.status === "queued")).length;
    return [
      agents > 0 ? `${agents} agent${agents === 1 ? "" : "s"}` : "",
      workflowRuns.size > 0 ? `${workflowRuns.size} workflow${workflowRuns.size === 1 ? "" : "s"}` : "",
    ].filter(Boolean).join(", ");
  }

  pi.on("agent_start", () => { runStarted = true; });

  pi.on("agent_before_settle", async (event, ctx) => {
    if (!isHeadless(ctx) || !hasBackgroundWork()) return;
    // A failed or aborted final turn ends the run; forcing a continuation into
    // it would reopen a run pi is tearing down (mirrors CompletionOutbox.onTurnEnd,
    // which suppresses on "aborted"/"error"). pi already short-circuits the abort
    // case before this boundary; guarding it too is harmless and symmetric.
    if (event.outcome !== "completed") return;
    process.stderr.write(
      `[pi-subagents] Waiting for background work to finish (${describeBackgroundWork()}). Press Ctrl+C to exit now.\n`,
    );
    const headlessWaitMinutes = getHeadlessWaitMinutes();
    let cancelCeiling: (() => void) | undefined;
    const ceiling = headlessWaitMinutes > 0
      ? new Promise<"ceiling">(resolve => {
          cancelCeiling = setLongTimeout(headlessWaitMinutes * 60_000, () => resolve("ceiling"));
        })
      : undefined;
    try {
      // Loops: a workflow starts agents, and a finished agent starts a queued one.
      while (hasBackgroundWork()) {
        const settled = allBackgroundWorkSettled();
        if ((await (ceiling ? Promise.race([settled, ceiling]) : settled)) !== "ceiling") continue;
        process.stderr.write(
          `[pi-subagents] Background work still running after ${headlessWaitMinutes} min (${describeBackgroundWork()}); ` +
            "stopping it. Set headlessWaitMinutes to 0 to wait indefinitely.\n",
        );
        for (const task of workflowTasks.values()) task.abortController.abort();
        manager.abortAll();
        // The stderr line is the report: drop the "stopped" notifications rather
        // than spend a turn on them, or leave them for the outbox's idle timer.
        await allBackgroundWorkSettled();
        outbox.take();
        return;
      }
    } finally {
      cancelCeiling?.();
    }
    const message = outbox.take();
    if (!message) return;
    return {
      entries: [...event.entries, {
        type: "custom_message" as const,
        customType: "subagent-notification",
        content: message.content,
        display: true,
        details: message.details,
      }],
      continue: true,
    };
  });

  /**
   * Headless teardown bookkeeping, called first when a session is really going
   * down (never on the mid-session main-turn switch): a workflow settling after
   * this point has no session to report into, so its delivery skips itself.
   */
  const onSessionTeardown = (reason: string | undefined, shutdownCtx: ExtensionContext | undefined): void => {
    sessionEnded = true;
    // `pi -p` with no prompt never starts a run, so a flag workflow has no turn
    // to report into and is stopped below. Claude Code's `-p` refuses to run
    // without input; say so rather than stop it silently.
    if (workflowRuns.size > 0 && !runStarted && reason === "quit" && shutdownCtx !== undefined && isHeadless(shutdownCtx)) {
      process.stderr.write(
        `[pi-subagents] --${WORKFLOW_FILE_FLAG} under -p needs a prompt; workflow stopped. ` +
          `Example: pi -p --${WORKFLOW_FILE_FLAG}=x.js "Report the result."\n`,
      );
    }
    workflowRuns.clear();
  };

  const resolveMention = (name: string) => manager.resolveMention(name);

  registerToolReportingUsage(pi, createGetResultTool({
    resolveAgentRef,
    resolveMention,
    isShowCostEnabled,
    outbox,
    pi,
  }), () => reportUsage, pendingUsage);

  registerToolReportingUsage(pi, createSteerTool({
    resolveAgentRef,
    resolveMention,
    workflowTasks,
    isShowCostEnabled,
    outbox,
    pi,
  }), () => reportUsage, pendingUsage);

  registerToolReportingUsage(pi, createAnswerTool({
    resolveAgentRef,
    resolveMention,
    isShowCostEnabled,
    outbox,
    pi,
  }), () => reportUsage, pendingUsage);

  const settingsDeps: SettingsMenuDeps = {
    pi,
    manager,
    widget,
    fleet,
    scheduler,
    reloadCustomAgents: () => reloadCustomAgents(),
    getStrictAgentFiles: () => strictAgentFiles,
    setStrictAgentFiles: (b) => { strictAgentFiles = b; },
    isWorkflowsEnabled,
    isWorkflowsPinned,
    setWorkflowsEnabled,
    isReportUsageEnabled,
    setReportUsage,
    isShowCostEnabled,
    setShowCost,
    isShowModelEnabled,
    setShowModel,
    getUIStyle,
    setUIStyle,
    getViewerStyle,
    setViewerStyle,
    isFleetViewEnabled,
    setFleetViewEnabled,
    getAgentMentionMode,
    setAgentMentionMode,
    getDefaultJoinMode,
    setDefaultJoinMode,
    getBackgroundByDefault,
    setBackgroundByDefault,
    isSchedulingEnabled,
    setSchedulingEnabled,
    setDisableDefaultAgents,
    getToolDescriptionMode,
    setToolDescriptionMode,
    getWorkflowReference,
    setWorkflowReference,
    getConfigCwd: configCwd,
  };

  const workflowMenuDeps: WorkflowMenuDeps = {
    tasks: workflowTasks,
    getCtx: () => currentCtx as unknown as ExtensionCommandContext | undefined,
    openRunInHub: (id, ctx) => fleet.openHub({ runId: id }, ctx?.ui as never),
  };

  const agentsMenuDeps: AgentsMenuDeps = {
    pi,
    manager,
    fleet,
    scheduler,
    workflowTasks,
    workflowMenuDeps,
    pauseDeps,
    reloadCustomAgents: () => reloadCustomAgents(),
    isWorkflowsEnabled,
    showSettings: (ctx) => showSettings(ctx, settingsDeps),
  };

  pi.registerCommand("agents", {
    description: "Manage agents",
    handler: async (args, ctx) => {
      const [action, ...rest] = args.trim().split(/\s+/);
      const target = rest.join(" ").trim() || undefined;
      if (action === "pause") { await pauseAgentsCommand(ctx, target, pauseDeps); return; }
      if (action === "resume") { await resumeAgentsCommand(ctx, target, pauseDeps); return; }
      if (action === "revive") { await reviveAgentsCommand(ctx, target, pauseDeps); return; }
      await showAgentsMenu(ctx, agentsMenuDeps);
    },
  });

  pi.registerCommand("pause", {
    description: "Pause all subagents (safe to quit; /continue resumes)",
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify("/pause takes no argument — for one agent use /agents pause [handle].", "warning");
        return;
      }
      await pauseAllCommand(ctx, pauseDeps);
    },
  });

  pi.registerCommand("continue", {
    description: "Resume agents parked by /pause (works after quit + reload)",
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify("/continue takes no argument — for one agent use /agents resume [handle].", "warning");
        return;
      }
      await continuePausedCommand(ctx, pauseDeps);
    },
  });

  fleet.setWorkflowSource(() => fleetWorkflows(workflowTasks), id => openWorkflowFromFleet(id, workflowMenuDeps));
  fleet.setWorkflowRunSource(
    id => {
      const task = workflowTasks.get(id);
      return task === undefined
        ? undefined
        : {
            progress: task.workflowProgress,
            task: {
              status: task.status,
              workflowName: task.workflowName,
              startTime: task.startTime,
              endTime: task.endTime,
              totalPausedMs: task.totalPausedMs,
            },
            meta: task.meta,
            agentCount: task.agentCount,
          };
    },
    id => {
      const task = workflowTasks.get(id);
      if (task === undefined || task.abortController.signal.aborted) return false;
      task.abortController.abort();
      return true;
    },
    id => {
      const task = workflowTasks.get(id);
      if (task === undefined || task.control === undefined) return undefined;
      const control = task.control;
      return {
        pause: () => {
          const ok = pauseWorkflowTask(task);
          if (ok && currentCtx) syncPauseManifest(currentCtx, park, manager, workflowTasks);
          return ok;
        },
        resume: () => {
          const ok = resumeWorkflowTask(task);
          if (ok && currentCtx) syncPauseManifest(currentCtx, park, manager, workflowTasks);
          return ok;
        },
        skip: index => control.skip(index) === true,
        retry: index => control.retry(index) === true,
      };
    },
  );

  const mentionHookDeps = {
    manager,
    isAgentMentionsEnabled,
    getAgentMentionMode,
    startBackgroundResume,
    resumeTurnLimit,
    registeredAgentTool,
    spawnTopLevel,
    pauseDeps,
  };

  registerMentionInputHook(pi, mentionHookDeps);

  const collisionsState = { collisionsChecked: false };
  const flagState = { workflowFlagHandled: false };
  const mentionState = { mentionProviderRegistered: false };

  registerSessionLifecycle(
    pi,
    {
      manager,
      park,
      widget,
      fleet,
      groupJoin,
      outbox,
      scheduler,
      foregroundHandoffs,
      workflowTasks,
      reloadCustomAgents: () => reloadCustomAgents(),
      syncPauseManifest: (c) => syncPauseManifest(c, park, manager, workflowTasks),
      pauseAgentRecord: (r) => pauseAgentRecord(r, pi, manager),
      pauseAgentAndSync: (c, r) => pauseAgentAndSync(c, r, pauseDeps),
      resumeAgentById: (c, r, p) => resumeAgentById(c, r, pauseDeps, p),
      resolveAgentRef,
      isSchedulingEnabled,
      isWorkflowsEnabled,
      resolveWorkflowCollisions: (c) => resolveWorkflowCollisions(pi, c, workflowTool.description, {
        isWorkflowsEnabled,
        isWorkflowsPinned,
        setWorkflowsDisabledByCollision: () => {
          workflowsEnabled = false;
        },
        updateUi: () => {
          widget.update();
          fleet.update();
        },
      }, collisionsState),
      runWorkflowFlag: (c) => runWorkflowFlag(pi, c, manager, agentActivity, workflowTasks, widget, fleet, outbox, isWorkflowsEnabled, flagState, () => reloadCustomAgents(), trackWorkflowRun, () => sessionEnded),
      onSessionTeardown,
      registerMentionProvider: (c) => registerMentionProvider(c, mentionHookDeps, mentionState),
      spawnTopLevel,
      ownsManagerRegistry,
      registryEntry,
      registerTurnGroup,
      getCurrentCtx: () => currentCtx,
      setCurrentCtx: (c) => { currentCtx = c; },
      applySessionSettings: (c) => { applyAndEmitLoaded(settingsAppliers, emitSettings, c.cwd); },
    },
    handoff,
  );
}
