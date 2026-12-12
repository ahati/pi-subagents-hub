import type { Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  buildAgentRegistry,
  formatAgentTypeList,
  getAgentConfigIn,
  getAvailableTypesIn,
  getToolDescriptionMode,
  resolveEnabledTypeIn,
  resolveTypeIn,
} from "./agent-types.js";
import { loadCustomAgents } from "./custom-agents.js";
import { isolationParam, resolveAgentInvocationConfig } from "./invocation-config.js";
import { consumeTerminalResult, waitForRecord } from "./manager/wait-for-record.js";
import { findSavedChild } from "./nested-saved-child.js";
import {
  createOutputFilePath,
  getOutputTranscriptDefault,
  streamToOutputFile,
  writeInitialEntry,
} from "./output-file.js";
import { resolveResumeTurnLimit } from "./runner/runner-settings.js";
import { formatQuestionCard, getForegroundOutcomeNote, getStatusNote, openQuestionsFooter, partialOutputSuffix } from "./status-note.js";
import {
  answerNestedSchema,
  deliverQuestionAnswer,
  getNestedResultSchema,
  queueOrSteerAgent,
  resolveAndScopeModel,
  resolveTargetQuestion,
  shouldWaitForRecord,
  steerNestedSchema,
} from "./tools/subagent-tool-core.js";
import type {
  AgentConfig,
  AgentInvocation,
  AgentQuestion,
  AgentRecord,
  IsolationMode,
  ThinkingLevel,
} from "./types.js";
import { addUsage, type LifetimeUsage } from "./usage.js";
import { isWorktreeIsolationEnabled } from "./worktree.js";

/**
 * Hard ceiling on nesting for every branch: main session = 0, its subagents = 1,
 * their children = 2. `0`/`1` disables nesting entirely. Set from
 * `subagents.json` (`maxSubagentDepth`). Read when a subagent session is built,
 * so a change applies to sessions started after it.
 */
let maxSubagentDepth = 2;

export function getMaxSubagentDepth(): number { return maxSubagentDepth; }
export function setMaxSubagentDepth(n: number): void { maxSubagentDepth = Math.max(0, Math.floor(n)); }

const NESTED_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent", "ask_parent", "answer_subagent"] as const;

interface NestedSpawnOptions {
  description: string;
  model?: Model<any>;
  maxTurns?: number;
  isolated?: boolean;
  inheritContext?: boolean;
  thinkingLevel?: ThinkingLevel;
  isBackground?: boolean;
  isolation?: IsolationMode;
  invocation?: AgentInvocation;
  signal?: AbortSignal;
  onAssistantUsage?: (usage: { input: number; output: number; cacheWrite: number }) => void;
  onSessionCreated?: (session: AgentSession) => void;
  depth: number;
  parentAgentId: string;
  maxSubagentDepth: number;
  configCwd?: string;
  rootSessionId?: string;
  /** Reopen this saved conversation (a child whose record is gone) instead of starting a new one. */
  resumeSessionFile?: string;
  /** The id the reopened child takes back, so the parent's `Agent ID:` keeps naming it. */
  reclaim?: { id?: string };
}

export interface NestedAgentManager {
  spawn(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    type: string,
    prompt: string,
    options: NestedSpawnOptions,
  ): string;
  /** Resolves once the spawned agent is running; rejects on a startup failure. */
  awaitStartup(id: string): Promise<void>;
  spawnAndWait(
    pi: ExtensionAPI,
    ctx: ExtensionContext,
    type: string,
    prompt: string,
    options: Omit<NestedSpawnOptions, "isBackground">,
    /** Fires synchronously after spawn, before the session exists — where the transcript is attached. */
    onSpawned?: (id: string) => void,
  ): Promise<{ id: string; record: AgentRecord }>;
  getRecord(id: string): AgentRecord | undefined;
  waitForBackgroundChild?(parentAgentId: string, signal?: AbortSignal): Promise<boolean>;
  resume(id: string, prompt: string, signal?: AbortSignal, options?: {
    maxTurns?: number;
    /** `maxTurns` was resolved against this branch's registry; do not re-resolve. */
    maxTurnsResolved?: boolean;
    onAssistantUsage?: (usage: LifetimeUsage) => void;
  }): Promise<AgentRecord | undefined>;
}

export interface NestedToolContext {
  manager: NestedAgentManager;
  pi: ExtensionAPI;
  parentAgentId: string;
  depth: number;
  maxSubagentDepth: number;
  /** "all" = any enabled agent; string[] = only those types. Never empty. */
  allowedSubagents: "all" | string[];
  /** Root used for agent/config discovery; may differ from the agent's working directory. */
  configCwd: string;
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError, details: {} };
}

function ownsRecord(record: AgentRecord | undefined, parentAgentId: string): record is AgentRecord {
  return record?.parentAgentId === parentAgentId;
}

/**
 * Who can actually answer this child's question, computed rather than assumed:
 * the nearest live ancestor not currently waiting for a nested child.
 * Spawn-time background/blocking flags do not describe that current wait.
 * Addressing a waiting owner would promise an answer it cannot send before
 * the child settles. The chain ends at a top-level agent
 * (`parentAgentId === undefined`), whose owner is the main session.
 *
 * `chainBlocked` on the root result says whether the main session can only
 * take its turn after this run settles — because the chain climbed through
 * blocked owners, or because this child is itself a foreground run the root
 * is blocked on. The tool text must not promise a mid-run answer then.
 */
function resolveAnswerer(manager: NestedAgentManager, child: AgentRecord): { kind: "agent"; record: AgentRecord } | { kind: "root"; chainBlocked: boolean } {
  const seen = new Set<string>([child.id]);
  let climbedBlocked = false;
  for (let id = child.parentAgentId; id !== undefined && !seen.has(id); ) {
    seen.add(id);
    const owner = manager.getRecord(id);
    if (!owner) break;
    if (owner.status === "running" && !owner.waitingForChildren) return { kind: "agent", record: owner };
    climbedBlocked = true;
    id = owner.parentAgentId;
  }
  return { kind: "root", chainBlocked: climbedBlocked || child.blocking === true };
}

/**
 * How the caller received this record, which decides the outcome wording.
 *
 *   - "inline": a foreground spawn or a resume. The full output is in this very
 *     result and no agent id was handed back, so the note must say there is
 *     nothing left to fetch — otherwise the parent invents an id, calls
 *     `get_subagent_result`, and hits "not owned by this parent" (#174, the same
 *     trap the top-level foreground path fell into).
 *   - "fetched": `get_subagent_result` on a background child. The parent holds a
 *     valid id and can poll again, so the background wording applies.
 */
type ResultPosition = "inline" | "fetched";

function formatRecord(record: AgentRecord, position: ResultPosition): string {
  // Matches the top-level format so one `Agent ID: (\S+)` reads either surface.
  const idLine = position === "inline" ? `Agent ID: ${record.id}` : "";
  if (record.status === "error") {
    const failure = [`Agent failed: ${record.error ?? "unknown error"}`, idLine].filter(Boolean).join("\n");
    return `${failure}${partialOutputSuffix(record)}`;
  }
  if (record.status === "queued" || record.status === "running") {
    return `Agent ${record.id} is ${record.status}.`;
  }
  // A truncated run must not read as a finished one. The top-level path carries
  // this in its result headline; a nested result has no headline, so the note
  // leads — appended, it would look like part of the child's own output.
  const text = record.result?.trim() || record.error?.trim() || "No output.";
  const note = position === "inline"
    ? getForegroundOutcomeNote(record.status)
    : getStatusNote(record.status);
  const header = [note ? `Nested agent${note}.` : "", idLine].filter(Boolean).join("\n");
  const noted = header ? `${header}\n\n${text}` : text;
  // Unanswered questions ride the result as a footer — the safety net when no
  // answerer reached the child mid-run. Formatted at read time, never merged
  // into record.result (same reason structuredJson is kept separate).
  const footer = openQuestionsFooter(record);
  return footer ? `${noted}\n\n${footer}` : noted;
}

/** Track active waits, including parallel calls, and clear them on every exit. */
async function whileWaiting<T>(context: NestedToolContext, action: () => Promise<T>): Promise<T> {
  const owner = context.manager.getRecord(context.parentAgentId);
  if (owner) owner.waitingForChildren = (owner.waitingForChildren ?? 0) + 1;
  try {
    return await action();
  } finally {
    if (owner) owner.waitingForChildren = Math.max(0, (owner.waitingForChildren ?? 1) - 1);
  }
}

/** Build child-safe orchestration tools scoped to one parent agent instance. */
export function createNestedSubagentTools(context: NestedToolContext): ToolDefinition[] {
  // Agents resolve from a registry built for THIS branch's config root (under
  // worktree isolation, the copy). Never via registerAgents — that is
  // process-global state shared with the main session and every other agent.
  const loadRegistry = () => buildAgentRegistry(loadCustomAgents(context.configCwd));
  const allowedTypesIn = (registry: Map<string, AgentConfig>): Set<string> | undefined =>
    context.allowedSubagents === "all"
      ? undefined
      : new Set(context.allowedSubagents.map(name => resolveTypeIn(registry, name) ?? name));
  const availableIn = (registry: Map<string, AgentConfig>): string[] => {
    const allowed = allowedTypesIn(registry);
    return getAvailableTypesIn(registry).filter(name => allowed === undefined || allowed.has(name));
  };

  const registry = loadRegistry();
  const available = availableIn(registry);
  // Same list as the main session's Agent tool (#457); a "custom" description
  // is written for the main session, so it counts as full here.
  const typeList = available.length > 0
    ? formatAgentTypeList(available, name => getAgentConfigIn(registry, name), getToolDescriptionMode() === "compact")
    : "none";

  /**
   * Resume a child whose record is gone — after a reload, or once this parent was
   * itself reopened from disk — from the conversation it saved: a session file
   * next to this parent's whose header names this parent's session as its parent.
   * It runs in the foreground, as a resume does, and takes its id back when known.
   */
  const reopenSavedChild = async (
    ref: string,
    prompt: string,
    maxTurns: number | undefined,
    signal: AbortSignal | undefined,
    ctx: ExtensionContext,
  ) => {
    // The parent's own file, as its record holds it; the tool context's when the record has none yet.
    const parentFile = context.manager.getRecord(context.parentAgentId)?.sessionFile ?? ctx.sessionManager?.getSessionFile?.();
    const saved = findSavedChild(parentFile, ref);
    if (saved === "ambiguous") {
      return textResult(`Several saved sessions of this parent share the id prefix "${ref.slice(0, 8)}"; cannot choose one to reopen.`, true);
    }
    if (saved === undefined) {
      return textResult(`Nested agent not found or not owned by this parent: "${ref}".`, true);
    }
    const registry = loadRegistry();
    const type = resolveEnabledTypeIn(registry, saved.type);
    const allowed = allowedTypesIn(registry);
    if (type === undefined || (allowed !== undefined && !allowed.has(type))) {
      return textResult(`Nested agent "${ref}" cannot be reopened: the ${saved.type} agent is no longer available to this parent.`, true);
    }
    if (context.depth >= context.maxSubagentDepth) {
      return textResult(
        `Nested subagent call blocked (depth=${context.depth}, max=${context.maxSubagentDepth}). Complete the task directly.`,
        true,
      );
    }
    try {
      const { record } = await whileWaiting(context, () => context.manager.spawnAndWait(context.pi, ctx, type, prompt, {
        description: `Resume ${saved.id ?? ref}`,
        maxTurns: resolveResumeTurnLimit(getAgentConfigIn(registry, type)?.maxTurns, maxTurns, undefined),
        onAssistantUsage: (usage) => {
          for (let id: string | undefined = context.parentAgentId; id !== undefined; ) {
            const ancestor = context.manager.getRecord(id);
            if (!ancestor) break;
            addUsage(ancestor.lifetimeUsage, usage);
            id = ancestor.parentAgentId;
          }
        },
        depth: context.depth + 1,
        parentAgentId: context.parentAgentId,
        maxSubagentDepth: context.maxSubagentDepth,
        configCwd: context.configCwd,
        rootSessionId: context.manager.getRecord(context.parentAgentId)?.rootSessionId,
        resumeSessionFile: saved.sessionFile,
        ...(saved.id !== undefined && { reclaim: { id: saved.id } }),
        signal,
      }));
      consumeTerminalResult(record);
      return textResult(formatRecord(record, "inline"), record.status === "error");
    } catch (err) {
      return textResult(err instanceof Error ? err.message : String(err), true);
    }
  };

  const agentTool = defineTool({
    name: NESTED_TOOL_NAMES[0],
    label: "Agent",
    description:
      "Launch a child-safe nested subagent for bounded delegated work. " +
      "Only use agent types allowed by this parent agent; nesting is depth-limited.\n\n" +
      `Available agent types and the tools they have access to:\n${typeList}\n\n` +
      "When run_in_background is true, you will receive a completion notification when it finishes; use get_subagent_result (wait: true) only if you need its output before continuing.",
    parameters: Type.Object({
      prompt: Type.String({ description: "Self-contained task for the nested agent." }),
      description: Type.String({ description: "Short 3-5 word task description." }),
      subagent_type: Type.String({ description: `Allowed nested agent type. Available: ${available.join(", ") || "none"}.` }),
      model: Type.Optional(Type.String({ description: "Optional provider/model override." })),
      thinking: Type.Optional(Type.String({ description: "Optional thinking level." })),
      max_turns: Type.Optional(Type.Number({ minimum: 1 })),
      run_in_background: Type.Optional(
        Type.Boolean({
          description: "Defaults to false for nested spawns — the call blocks and returns the child's result inline. Set true to run in the background; you will receive a completion notification when it finishes (or can check with get_subagent_result).",
        }),
      ),
      resume: Type.Optional(Type.String({ description: "Resume a nested agent owned by this parent, by the id reported on the `Agent ID:` line of its result." })),
      isolated: Type.Optional(Type.Boolean()),
      inherit_context: Type.Optional(Type.Boolean()),
      ...isolationParam(isWorktreeIsolationEnabled()),
    }),
    execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
      if (params.resume) {
        const existing = context.manager.getRecord(params.resume);
        if (existing !== undefined && !ownsRecord(existing, context.parentAgentId)) {
          return textResult(`Nested agent not found or not owned by this parent: "${params.resume}".`, true);
        }
        if (existing === undefined) {
          // Not in memory — a reload, or this parent reopened from disk. Fall
          // back to the conversation the child saved, when it saved one.
          return reopenSavedChild(params.resume, params.prompt, params.max_turns, signal, ctx);
        }
        // Frontmatter authoritative, as on the spawn path, then the call's
        // limit, the limit the child was spawned with, and the default. Resolved
        // here against THIS branch's registry: the manager's own fallback reads
        // the process-global one, so a same-named main-config agent could
        // otherwise impose its `max_turns` on a nested resume (#423).
        const resumed = await whileWaiting(context, () => context.manager.resume(params.resume!, params.prompt, signal, {
          maxTurns: resolveResumeTurnLimit(
            getAgentConfigIn(loadRegistry(), existing.type)?.maxTurns,
            params.max_turns,
            existing.invocation?.maxTurns,
          ),
          maxTurnsResolved: true,
          onAssistantUsage: (usage) => {
            for (let id: string | undefined = context.parentAgentId; id !== undefined; ) {
              const ancestor = context.manager.getRecord(id);
              if (!ancestor) break;
              addUsage(ancestor.lifetimeUsage, usage);
              id = ancestor.parentAgentId;
            }
          },
        }));
        if (resumed) consumeTerminalResult(resumed);
        return resumed
          ? textResult(formatRecord(resumed, "inline"), resumed.status === "error")
          : textResult(`Failed to resume nested agent "${params.resume}".`, true);
      }

      if (context.depth >= context.maxSubagentDepth) {
        return textResult(
          `Nested subagent call blocked (depth=${context.depth}, max=${context.maxSubagentDepth}). Complete the task directly.`,
          true,
        );
      }

      // Reloaded per call so new agent files are picked up without a restart.
      const registry = loadRegistry();
      const rawType = params.subagent_type;
      // Strict resolve, never the fallback policy: a project-level
      // `fallbackSubagent` must not hand a nested caller an agent its allowlist
      // never named. The list stays allowlist-filtered so a typo can't enumerate
      // agents this parent may not reach.
      const resolvedType = resolveEnabledTypeIn(registry, rawType);
      if (resolvedType === undefined) {
        return textResult(
          `Unknown or disabled nested agent type: "${rawType}". Allowed: ${availableIn(registry).join(", ") || "none"}.`,
          true,
        );
      }
      const allowed = allowedTypesIn(registry);
      if (allowed !== undefined && !allowed.has(resolvedType)) {
        return textResult(
          `Nested agent type "${resolvedType}" is not allowed for this parent. Allowed: ${[...allowed].join(", ")}.`,
          true,
        );
      }

      const config = getAgentConfigIn(registry, resolvedType);
      // Foreground regardless of `backgroundByDefault` — see the reasoning on
      // ResolveOptions. An explicit `true` here still opts in.
      const invocation = resolveAgentInvocationConfig(config, params, {
        worktreeAllowed: isWorktreeIsolationEnabled(),
        defaultRunInBackground: false,
      });
      // Same scopeModels policy as the top-level Agent tool — a nested spawn
      // must not escape the allowlist. A "warn" verdict proceeds silently:
      // child sessions have no UI surface to toast to.
      const modelResult = resolveAndScopeModel({
        modelInput: invocation.modelInput,
        callerSupplied: invocation.modelFromParams,
        fallbackModel: ctx.model,
        modelRegistry: ctx.modelRegistry,
        cwd: context.configCwd,
        agentLabel: config?.displayName ?? resolvedType,
      });
      if (!modelResult.success) return textResult(modelResult.error, true);
      const model = modelResult.model;

      // The whole branch shares the root session's transcript directory; read it
      // off the owning parent rather than this child session's own id.
      const rootSessionId = context.manager.getRecord(context.parentAgentId)?.rootSessionId;
      const childDepth = context.depth + 1;
      const options: NestedSpawnOptions = {
        description: params.description,
        model,
        maxTurns: invocation.maxTurns,
        isolated: invocation.isolated,
        inheritContext: invocation.inheritContext,
        thinkingLevel: invocation.thinking,
        isolation: invocation.isolation,
        invocation: {
          thinking: invocation.thinking,
          maxTurns: invocation.maxTurns,
          isolated: invocation.isolated,
          inheritContext: invocation.inheritContext,
          runInBackground: invocation.runInBackground,
          isolation: invocation.isolation,
        },
        // Nested children are hidden from every reporting surface, so their spend
        // would otherwise be unattributable. Fold it into every ancestor's record:
        // the top-level one appears in lifecycle events, completion notifications,
        // and `/agents`, and those all read `lifetimeUsage`. The whole chain is
        // walked, not just the immediate parent — a spawn callback only fires for
        // that child's OWN turns, so stopping at one level would hide a
        // great-grandchild from the only record anyone can see. (The live
        // widget/fleet counters read their own per-agent activity tracker, which
        // still sees only the top-level agent's own turns.)
        onAssistantUsage: (usage) => {
          for (let id: string | undefined = context.parentAgentId; id !== undefined; ) {
            const ancestor = context.manager.getRecord(id);
            if (!ancestor) break;
            addUsage(ancestor.lifetimeUsage, usage);
            id = ancestor.parentAgentId;
          }
        },
        depth: childDepth,
        parentAgentId: context.parentAgentId,
        maxSubagentDepth: context.maxSubagentDepth,
        configCwd: context.configCwd,
        rootSessionId,
      };

      // Transcript wiring, same gate as the top-level path: the child's
      // `output_transcript` frontmatter wins, else the project default. Without
      // it a nested run leaves no artifact but the string it returned — the
      // parent's own transcript records the call and the answer, never the tool
      // calls in between, which is exactly what a misbehaving child needs to
      // explain itself. Filed under the ROOT session and this branch's config
      // root, so a nested transcript lands in the same `tasks/` directory as its
      // ancestors' rather than in a directory of its own.
      const transcriptSessionId =
        rootSessionId !== undefined && (config?.outputTranscript ?? getOutputTranscriptDefault())
          ? rootSessionId
          : undefined;
      let childId: string | undefined;
      const attachTranscript = (id: string): void => {
        childId = id;
        if (transcriptSessionId === undefined) return;
        const rec = context.manager.getRecord(id);
        if (!rec) return;
        rec.outputFile = createOutputFilePath(context.configCwd, id, transcriptSessionId);
        writeInitialEntry(rec.outputFile, id, params.prompt, ctx.cwd);
      };
      options.onSessionCreated = (session) => {
        const rec = childId === undefined ? undefined : context.manager.getRecord(childId);
        if (rec?.outputFile && childId !== undefined) {
          rec.outputCleanup = streamToOutputFile(session, rec.outputFile, childId, ctx.cwd);
        }
      };

      // `ctx` is forwarded to the manager unmodified, never captured at tool-build
      // time: each AgentSession builds its own ExtensionRunner from that session's
      // cwd/sessionManager/modelRegistry, so this is the CHILD's context. Capturing
      // one earlier would silently give a grandchild the wrong worktree base, the
      // wrong conversation under inherit_context, and the wrong inherited model.
      //
      // spawn() throws on strict worktree-isolation failure and cwd validation —
      // report it as a tool error, like the top-level Agent tool does, instead of
      // letting it escape into the child's turn.
      try {
        if (invocation.runInBackground) {
          const id = context.manager.spawn(context.pi, ctx, resolvedType, params.prompt, {
            ...options,
            isBackground: true,
          });
          // Synchronous, before the event loop yields — onSessionCreated fires
          // asynchronously inside runAgent, so the file is attached in time.
          attachTranscript(id);
          // Worktree isolation starts the agent asynchronously; surface its
          // failure as a tool error, like the synchronous throw used to.
          await context.manager.awaitStartup(id);
          return textResult(
            `Nested agent started in background. Agent ID: ${id}\n` +
            "You will be notified when this agent completes.\n" +
            "Continue with other work (do not poll), or call get_subagent_result with wait: true if you need its report before continuing. Use steer_subagent to send it messages.",
          );
        }

        const { record } = await whileWaiting(context, () => context.manager.spawnAndWait(
          context.pi,
          ctx,
          resolvedType,
          params.prompt,
          { ...options, signal },
          attachTranscript,
        ));
        consumeTerminalResult(record);
        return textResult(formatRecord(record, "inline"), record.status === "error");
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true);
      }
    },
  });

  const resultTool = defineTool({
    name: NESTED_TOOL_NAMES[1],
    label: "Get Nested Agent Result",
    description: "Check or wait for a background nested agent owned by this parent.",
    parameters: getNestedResultSchema,
    execute: async (_toolCallId, params, signal) => {
      const record = context.manager.getRecord(params.agent_id);
      if (!ownsRecord(record, context.parentAgentId)) {
        return textResult(`Nested agent not found or not owned by this parent: "${params.agent_id}".`, true);
      }
      // Terminal status may precede cleanup; wait before serving its final output.
      // Cancellation stops only this wait; the nested child keeps running and
      // stays unconsumed. Queued records have no promise until the manager starts
      // them, so poll — abortably — until they leave the queue, then await.
      if (shouldWaitForRecord(record, params.wait)) {
        const owner = context.manager.getRecord(context.parentAgentId);
        if (owner) {
          owner.waitingChildIds ??= new Set();
          owner.waitingChildIds.add(record.id);
        }
        try {
          await whileWaiting(context, () => waitForRecord(record, signal));
          consumeTerminalResult(record);
        } finally {
          owner?.waitingChildIds?.delete(record.id);
        }
      } else {
        consumeTerminalResult(record);
      }
      return textResult(formatRecord(record, "fetched"), record.status === "error");
    },
  });

  const steerTool = defineTool({
    name: NESTED_TOOL_NAMES[2],
    label: "Steer Nested Agent",
    description: "Send guidance to a running nested agent owned by this parent.",
    parameters: steerNestedSchema,
    execute: async (_toolCallId, params) => {
      const record = context.manager.getRecord(params.agent_id);
      if (!ownsRecord(record, context.parentAgentId) || record.status !== "running") {
        return textResult(`Running nested agent not found or not owned by this parent: "${params.agent_id}".`, true);
      }
      const res = await queueOrSteerAgent({ record, message: params.message });
      if ("error" in res) {
        return textResult(`Failed to steer nested agent: ${res.error}`, true);
      }
      if (res.queued) {
        return textResult(`Steering message queued for nested agent ${params.agent_id}.`);
      }
      return textResult(`Steering message sent to nested agent ${params.agent_id}.`);
    },
  });

  return [agentTool, resultTool, steerTool, ...createAskAnswerTools({
    manager: context.manager,
    pi: context.pi,
    parentAgentId: context.parentAgentId,
  })];
}

/** Everything the ask/answer tools need — an owner and the bus, nothing else. */
export interface AskAnswerContext {
  manager: NestedAgentManager;
  pi: ExtensionAPI;
  /** This session's own record id — what its children carry as parentAgentId. */
  parentAgentId: string;
}

/**
 * ask_parent + answer_subagent, on their own. Asking needs an owner, never
 * delegation headroom, so this pair is injected into EVERY non-isolated
 * subagent at any depth — with or without an allowlist — while the delegation
 * tools above stay behind the allowedSubagents and depth-cap gates.
 */
export function createAskAnswerTools(context: AskAnswerContext): ToolDefinition[] {
  /**
   * The child asks its owner a question and, in mailbox mode, keeps working on
   * its stated assumption. Never blocks: a blocked child holds a concurrency
   * slot and an owner's attention; suspension (`block: true`) lands with the
   * pause-gate work and is refused for now.
   */
  const askTool = defineTool({
    name: NESTED_TOOL_NAMES[3],
    label: "Ask Parent",
    description:
      "Ask your parent agent for a decision or fact you cannot resolve yourself. " +
      "The question is delivered to your parent (or the main session) and you CONTINUE WORKING on your stated assumption; " +
      "the answer arrives later as a steering message. Ask at most one open question at a time — asking again supersedes the previous one.",
    parameters: Type.Object({
      question: Type.String({ description: "The specific decision or fact you need." }),
      context: Type.Optional(Type.String({ description: "What you tried and why you cannot resolve it yourself." })),
      assumption: Type.Optional(Type.String({ description: "What you will do if no answer arrives. State it so your parent can correct course cheaply." })),
      block: Type.Optional(Type.Boolean({ description: "Not supported yet — suspension is refused. Ask without it." })),
    }),
    execute: async (_toolCallId, params) => {
      // The suite is built per child session; `parentAgentId` in the context is
      // THIS session's own record id (its children carry it as their parent).
      const self = context.manager.getRecord(context.parentAgentId);
      if (!self) return textResult("Agent record not found; the question cannot be routed.", true);
      if (params.block) {
        return textResult("Suspension is not available yet — ask without block and continue on your stated assumption.", true);
      }

      const open = (self.questions ?? []).filter(q => q.state === "open" || q.state === "delivered");
      for (const q of open) q.state = "superseded";
      const q: AgentQuestion = {
        id: `q-${(self.questions?.length ?? 0) + 1}`,
        question: params.question,
        ...(params.context !== undefined ? { context: params.context } : {}),
        ...(params.assumption !== undefined ? { assumption: params.assumption } : {}),
        mode: "mailbox",
        state: "open",
        askedAt: Date.now(),
      };
      if (!self.questions) self.questions = [];
      self.questions.push(q);

      const card = formatQuestionCard(self, q);
      const answerer = resolveAnswerer(context.manager, self);
      if (answerer.kind === "agent") {
        const owner = answerer.record;
        // Mark delivered before the await: an owner that answers within the
        // steer's resolution window must not be clobbered back to delivered.
        q.state = "delivered";
        q.deliveredTo = owner.id;
        const res = await queueOrSteerAgent({ record: owner, message: card });
        if ("error" in res) {
          // Undeliverable right now: the question stays on the record and the
          // result-time footer still surfaces it to whoever reads the result.
          if (q.state === "delivered") {
            q.state = "open";
            q.deliveredTo = undefined;
          }
          return textResult(`Question ${q.id} recorded but could not be delivered mid-run; it will ride your result. Continue on your stated assumption.`);
        }
        const delivery = owner.blocking
          ? "your parent is mid-task, so the answer may only arrive at its next turn or with your result"
          : "the answer will reach you mid-run as a steering message";
        const superseded = open.length > 0 ? ` Supersedes ${open.map(x => x.id).join(", ")}.` : "";
        return textResult(`Question ${q.id} delivered to your parent agent (${owner.type} "${owner.description}").${superseded} Continue on your stated assumption — ${delivery}.`);
      }

      // Owner chain dead or fully blocked: the main session answers. Sent as a
      // steer that triggers a turn when idle; if the root turn is aborted the
      // message is lost, and the result-time footer remains the safety net.
      // Mark delivered before the send, same anti-clobber order as above.
      q.state = "delivered";
      q.deliveredTo = "root";
      try {
        context.pi.sendMessage(
          { customType: "subagent-question", content: card, display: true },
          { deliverAs: "steer", triggerTurn: true },
        );
      } catch {
        q.state = "open";
        q.deliveredTo = undefined;
        return textResult(`Question ${q.id} recorded but could not be delivered; it will ride your result. Continue on your stated assumption.`);
      }
      const rootDelivery = answerer.chainBlocked
        ? "the main session is waiting on this run, so expect the answer only with your result — finish cleanly"
        : "the answer will reach you as a steering message, or rides your result if the run ends first";
      return textResult(`Question ${q.id} delivered to the main session. Continue on your stated assumption — ${rootDelivery}.`);
    },
  });

  /** The owner answers one of its children's open questions. */
  const answerTool = defineTool({
    name: NESTED_TOOL_NAMES[4],
    label: "Answer Nested Agent",
    description: "Answer a question one of your nested agents asked via ask_parent. The answer is delivered to the (still running) agent as a steering message.",
    parameters: answerNestedSchema,
    execute: async (_toolCallId, params) => {
      const record = context.manager.getRecord(params.agent_id);
      const target = resolveTargetQuestion(record, params.question_id);
      const q = target.question;
      // The direct owner answers its own child's question — and so does any
      // session the card was routed to: resolveAnswerer skips blocked owners,
      // so the card may legitimately land on a grandparent rather than the
      // child's own `parentAgentId`.
      const routed = q !== undefined && q.deliveredTo === context.parentAgentId;
      if (!record || (!ownsRecord(record, context.parentAgentId) && !routed)) {
        return textResult(`Nested agent not found or not owned by this parent: "${params.agent_id}".`, true);
      }
      if (!q) {
        return textResult(`No open question${params.question_id ? ` "${params.question_id}"` : ""} on agent ${params.agent_id}${target.closedReason ?? ""}.`, true);
      }
      if (record.status !== "running" && record.status !== "queued") {
        return textResult(`Agent ${params.agent_id} already finished (${record.status}); the question rode its result. Resume it with the answer instead.`, true);
      }
      const delivery = await deliverQuestionAnswer({
        record,
        question: q,
        answer: params.answer,
        answeredBy: context.parentAgentId,
      });
      if (!delivery.success) {
        return textResult(`Failed to deliver the answer to agent ${params.agent_id}: ${delivery.error}`, true);
      }
      return textResult(`Answer to ${q.id} delivered to agent ${params.agent_id}.`);
    },
  });

  return [askTool, answerTool];
}
