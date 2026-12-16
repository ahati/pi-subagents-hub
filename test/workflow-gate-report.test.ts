/**
 * workflow-gate-report.test.ts — `agent({ gate, gateMode: "report" })`.
 *
 * Report mode keeps a failing gate from failing the call: the call settles ok,
 * is journaled ok, and resolves to `{ answer, gate: { passed, exitCode, output } }`
 * so the script can see why the gate failed and repair it in a loop. With no
 * `gateMode` the gate fails the call exactly as before.
 */

import { describe, expect, it } from "vitest";
import { journalKey, type WorkflowJournalEntry } from "../src/workflow/journal.js";
import type { WorkflowAgentEntry, WorkflowEntry } from "../src/workflow/progress.js";
import {
  GATE_OUTPUT_TAIL,
  type RunWorkflowOptions,
  runWorkflow,
  type WorkflowGateResult,
  type WorkflowHost,
  type WorkflowRunResult,
  type WorkflowSpawnRequest,
  type WorkflowSpawnResult,
} from "../src/workflow/runtime.js";

const HEAD = 'export const meta = { name: "probe", description: "a test workflow" };\n';

interface GateCall {
  command: string;
  agentId: string;
  cwd?: string;
}

function stubHost(options?: {
  reply?: (request: WorkflowSpawnRequest) => Promise<WorkflowSpawnResult> | WorkflowSpawnResult;
  gate?: (command: string) => Promise<WorkflowGateResult> | WorkflowGateResult;
}): { host: WorkflowHost; calls: WorkflowSpawnRequest[]; gateCalls: GateCall[] } {
  const calls: WorkflowSpawnRequest[] = [];
  const gateCalls: GateCall[] = [];
  return {
    calls,
    gateCalls,
    host: {
      async spawnAgent(request) {
        calls.push(request);
        return options?.reply ? await options.reply(request) : { ok: true, text: `ok:${request.prompt}` };
      },
      abortAgent() {},
      async runGate(command, gateOptions) {
        gateCalls.push({ command, agentId: gateOptions.agentId, cwd: gateOptions.cwd });
        return options?.gate ? await options.gate(command) : { ok: true, output: "", exitCode: 0 };
      },
    },
  };
}

function run(body: string, options: Omit<RunWorkflowOptions, "script">): Promise<WorkflowRunResult> {
  return runWorkflow({ script: HEAD + body, ...options });
}

function recorder() {
  const entries: WorkflowJournalEntry[] = [];
  return { entries, append: (entry: WorkflowJournalEntry) => entries.push(entry) };
}

const latest = (progress: readonly WorkflowEntry[], index: number): WorkflowAgentEntry | undefined =>
  progress
    .filter((entry): entry is WorkflowAgentEntry => entry.type === "workflow_agent")
    .filter(entry => entry.index === index)
    .at(-1);

describe("gateMode: report", () => {
  it("(a) settles ok when the gate fails, returning the answer beside the verdict", async () => {
    const { host, gateCalls } = stubHost({
      gate: () => ({ ok: false, output: "FAIL src/auth.test.ts\n1 failing", exitCode: 1 }),
    });

    const result = await run('return await agent("fix the auth test", { gate: "npm test", gateMode: "report" });', {
      host,
    });

    expect(result.status).toBe("completed");
    expect(result.value).toEqual({
      answer: "ok:fix the auth test",
      gate: { passed: false, exitCode: 1, output: "FAIL src/auth.test.ts\n1 failing" },
    });
    expect(latest(result.progress, 0)?.state).toBe("done");
    expect(gateCalls).toEqual([{ command: "npm test", agentId: "wf-agent-0", cwd: undefined }]);
  });

  it("(b) reports a passing gate as passed:true with its exit code and output", async () => {
    const { host } = stubHost({ gate: () => ({ ok: true, output: "42 passing", exitCode: 0 }) });

    const result = await run('return await agent("fix it", { gate: "npm test", gateMode: "report" });', { host });

    expect(result.status).toBe("completed");
    expect(result.value).toEqual({
      answer: "ok:fix it",
      gate: { passed: true, exitCode: 0, output: "42 passing" },
    });
  });

  it("(c) leaves the default mode unchanged: a failing gate still fails the call", async () => {
    const { host } = stubHost({ gate: () => ({ ok: false, output: "1 failing", exitCode: 1 }) });

    const result = await run('return await agent("x", { gate: "npm test" });', { host });

    expect(result.status).toBe("completed");
    expect(result.value).toBeNull();
    const entry = latest(result.progress, 0);
    expect(entry?.state).toBe("error");
    expect(entry?.error).toBe("1 failing");
  });

  it("(d) replays a report-mode run whose gate failed and was later repaired, without re-running gates", async () => {
    const script = [
      'const first = await agent("fix it", { label: "fix", gate: "npm test", gateMode: "report" });',
      'const second = await agent("repair", { label: "repair", gate: "npm test", gateMode: "report" });',
      "return [first, second];",
    ].join("\n");
    let gateRun = 0;
    const first = recorder();
    await run(script, {
      host: stubHost({
        reply: request => ({ ok: true, text: `done:${request.label}` }),
        gate: () =>
          gateRun++ === 0 ?
            { ok: false, output: "1 failing", exitCode: 1 }
          : { ok: true, output: "3 passing", exitCode: 0 },
      }).host,
      journal: first,
    });
    expect(first.entries.map(entry => entry.ok)).toEqual([true, true]);

    const replayed = stubHost({
      reply: () => {
        throw new Error("a replayed call must not spawn");
      },
      gate: () => {
        throw new Error("a replayed call must not re-run its gate");
      },
    });
    const result = await run(script, { host: replayed.host, journal: { entries: first.entries } });

    expect(result.status).toBe("completed");
    expect(result.replayedCount).toBe(2);
    expect(replayed.calls).toEqual([]);
    expect(replayed.gateCalls).toEqual([]);
    expect(result.value).toEqual([
      { answer: "done:fix", gate: { passed: false, exitCode: 1, output: "1 failing" } },
      { answer: "done:repair", gate: { passed: true, exitCode: 0, output: "3 passing" } },
    ]);
  });

  it("(e) changes the journal key, so a report-mode run never replays a default-mode journal", async () => {
    expect(journalKey({ prompt: "a", gate: "npm test" })).not.toBe(
      journalKey({ prompt: "a", gate: "npm test", gateMode: "report" }),
    );

    const script = 'return await agent("fix it", { gate: "npm test", gateMode: "report" });';
    const plain = recorder();
    await run('return await agent("fix it", { gate: "npm test" });', {
      host: stubHost({ gate: () => ({ ok: true, output: "3 passing", exitCode: 0 }) }).host,
      journal: plain,
    });

    const live = stubHost({ gate: () => ({ ok: false, output: "1 failing", exitCode: 1 }) });
    const reportRun = await run(script, { host: live.host, journal: { entries: plain.entries } });

    expect(reportRun.replayedCount).toBe(0);
    expect(live.calls).toHaveLength(1);
    expect(live.gateCalls).toHaveLength(1);
    expect(reportRun.value).toEqual({
      answer: "ok:fix it",
      gate: { passed: false, exitCode: 1, output: "1 failing" },
    });
  });

  it("(f) validates a schema answer as today and rides the gate result beside it", async () => {
    const { host, gateCalls } = stubHost({
      reply: request => (request.schema !== undefined ? { ok: true, text: '{"ok":true}' } : { ok: true, text: "x" }),
      gate: () => ({ ok: false, output: "1 failing", exitCode: 2 }),
    });

    const result = await run(
      'const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };\n' +
        'return await agent("judge", { schema, gate: "npm test", gateMode: "report" });',
      { host },
    );

    expect(result.status).toBe("completed");
    expect(result.value).toEqual({
      answer: { ok: true },
      gate: { passed: false, exitCode: 2, output: "1 failing" },
    });
    expect(gateCalls).toHaveLength(1);
  });

  it("(f) still fails a schema answer that does not validate, without running the gate", async () => {
    const { host, gateCalls } = stubHost({
      reply: () => ({ ok: true, text: "not json" }),
      gate: () => ({ ok: true, output: "3 passing", exitCode: 0 }),
    });

    const result = await run(
      'const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };\n' +
        'return await agent("judge", { schema, gate: "npm test", gateMode: "report" });',
      { host },
    );

    expect(result.value).toBeNull();
    expect(gateCalls).toEqual([]);
  });

  it("caps gate output to the journal's tail limit", async () => {
    const noise = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
    const { host } = stubHost({
      gate: () => ({ ok: false, output: `${noise}\n3 passing`, exitCode: 1 }),
    });

    const result = await run('return await agent("x", { gate: "npm test", gateMode: "report" });', { host });

    const value = result.value as { gate: { output: string } };
    expect(value.gate.output.endsWith("3 passing")).toBe(true);
    expect(value.gate.output.startsWith("…")).toBe(true);
    expect(value.gate.output.length).toBeLessThanOrEqual(GATE_OUTPUT_TAIL + 1);
  });

  it("rejects an unknown gateMode and one without a gate", async () => {
    const { host, calls } = stubHost();
    const unknown = await run('return await agent("x", { gate: "npm test", gateMode: "warn" });', { host });
    expect(unknown.status).toBe("failed");
    expect(unknown.error).toContain('agent() opts.gateMode must be "report".');
    const gateless = await run('return await agent("x", { gateMode: "report" });', { host });
    expect(gateless.status).toBe("failed");
    expect(gateless.error).toContain("agent() opts.gateMode requires opts.gate.");
    expect(calls).toEqual([]);
  });
});
