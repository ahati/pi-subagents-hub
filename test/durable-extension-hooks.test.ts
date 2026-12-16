import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../src/agent-runner.js";
import { registerAgents } from "../src/agent-types.js";
import { installDurableExtensionHookBridge } from "../src/runner/durable-extension-hooks.js";
import { registerFauxProvider } from "./helpers/pi-ai.js";

vi.setConfig({ testTimeout: 30_000 });

const usage = {
	input: 10,
	output: 3,
	cacheRead: 2,
	cacheWrite: 5,
	totalTokens: 20,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
};

function answer(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "runner-faux",
		model: "runner-model",
		usage: structuredClone(usage),
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

describe("durable extension request hooks", () => {
	let cwd: string;
	let previousAgentDir: string | undefined;
	let previousHome: string | undefined;
	let faux: ReturnType<typeof registerFauxProvider>;

	beforeEach(() => {
		cwd = mkdtempSync(join(tmpdir(), "durable-extension-hooks-"));
		previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		previousHome = process.env.HOME;
		const agentDir = join(cwd, "agent");
		process.env.PI_CODING_AGENT_DIR = agentDir;
		process.env.HOME = cwd;
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		writeFileSync(
			join(agentDir, "extensions", "hooks.js"),
			`export default function (pi) {
	pi.on("context", async (event, ctx) => {
		const entries = ctx.sessionManager.buildContextEntries();
		const users = entries.filter((entry) => entry.type === "message" && entry.message?.role === "user");
		const first = users[0]?.message?.content;
		const firstText = typeof first === "string" ? first : JSON.stringify(first ?? "");
		return {
			messages: [
				...event.messages,
				{ role: "user", content: "EXT_HOOK users=" + users.length + " first=" + firstText.includes("first prompt") },
			],
		};
	});
	pi.on("before_provider_request", async (event) => {
		if (event.payload && typeof event.payload === "object") {
			return { ...event.payload, extensionMarker: "PAYLOAD_HOOK" };
		}
		return event.payload;
	});
}
`,
		);
		faux = registerFauxProvider({ provider: "runner-faux", models: [{ id: "runner-model", contextWindow: 1000 }] });
		registerAgents(
			new Map([
				[
					"hook-test",
					{
						name: "hook-test",
						description: "hook test",
						builtinToolNames: ["read"],
						extensions: true,
						skills: false,
						systemPrompt: "Test",
						promptMode: "replace",
						persistSession: false,
						inheritContext: false,
						runInBackground: false,
						isolated: false,
					},
				],
			]),
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		faux.unregister();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		rmSync(cwd, { recursive: true, force: true });
	});

	it("runs extension context and before_provider_request handlers in the durable runner", async () => {
		const model = faux.getModel();
		const seenMessages: Message[][] = [];
		const seenPayloads: unknown[] = [];
		const stream = (_model: unknown, context: { messages: Message[] }, opts: any) => {
			const events = new AssistantMessageEventStream();
			seenMessages.push(context.messages);
			queueMicrotask(async () => {
				try {
					const payload = { messages: context.messages };
					seenPayloads.push(opts?.onPayload ? await opts.onPayload(payload) : payload);
					const message = answer("done");
					events.push({ type: "done", reason: "stop", message });
					events.end();
				} catch (error) {
					events.endWithError(error);
				}
			});
			return events;
		};
		const ctx: any = {
			cwd,
			isProjectTrusted: () => true,
			model,
			getSystemPrompt: () => "Parent",
			modelRegistry: {
				find: () => model,
				getAll: () => [model],
				getAvailable: () => [model],
				hasConfiguredAuth: () => true,
				getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }),
				streamSimple: stream,
				stream,
			},
		};

		let session: any;
		const warnings: unknown[] = [];
		const result = await runAgent(ctx, "hook-test", "first prompt", {
			pi: { exec: async () => ({ code: 1, stdout: "", stderr: "" }) },
			onSessionCreated: (created: any) => { session = created; },
			onToolActivity: (activity: unknown) => { warnings.push(activity); },
		});

		expect(warnings).toEqual([]);
		expect(session._extensionRunner.hasHandlers("context")).toBe(true);
		expect(session._extensionRunner.hasHandlers("before_provider_request")).toBe(true);
		expect(result.failure).toBeUndefined();
		expect(seenMessages[0].some((message) => JSON.stringify(message.content).includes("EXT_HOOK"))).toBe(true);
		const injected = seenMessages[0].find((message) => JSON.stringify(message.content).includes("EXT_HOOK"));
		expect(JSON.stringify(injected?.content)).toContain("users=1");
		expect(JSON.stringify(injected?.content)).toContain("first=true");
		expect(seenPayloads[0]).toMatchObject({ extensionMarker: "PAYLOAD_HOOK" });
	});

	it("stays out of the way when no extension handles request hooks", () => {
		const installs: unknown[] = [];
		const registry = {
			installed: () => [],
			extension: () => undefined,
			tools: () => [],
			sections: () => [],
			tasks: () => [],
			task: () => undefined,
			snapshot: () => undefined,
			subscribe: () => () => undefined,
			install: (extension: unknown) => installs.push(extension),
			uninstall: () => undefined,
		} as any;
		const extensionRunner = {
			hasHandlers: () => false,
			emitContext: vi.fn(),
			emitBeforeProviderRequest: vi.fn(),
		};

		installDurableExtensionHookBridge({
			registry,
			extensionRunner,
			syncSession: vi.fn(async () => undefined),
		});

		expect(installs).toHaveLength(0);
	});

	it("syncs the child session before before_provider_request-only handlers", async () => {
		writeFileSync(
			join(cwd, "agent", "extensions", "hooks.js"),
			`export default function (pi) {
	pi.on("before_provider_request", async (event, ctx) => {
		const entries = ctx.sessionManager.buildContextEntries();
		const users = entries.filter((entry) => entry.type === "message" && entry.message?.role === "user");
		const first = users[0]?.message?.content;
		const firstText = typeof first === "string" ? first : JSON.stringify(first ?? "");
		if (!event.payload || typeof event.payload !== "object") return event.payload;
		return { ...event.payload, extensionMarker: "users=" + users.length + " first=" + firstText.includes("first prompt") };
	});
}
`,
		);
		const model = faux.getModel();
		const seenPayloads: unknown[] = [];
		const stream = (_model: unknown, context: { messages: Message[] }, opts: any) => {
			const events = new AssistantMessageEventStream();
			queueMicrotask(async () => {
				try {
					const payload = { messages: context.messages };
					seenPayloads.push(opts?.onPayload ? await opts.onPayload(payload) : payload);
					events.push({ type: "done", reason: "stop", message: answer("done") });
					events.end();
				} catch (error) {
					events.endWithError(error);
				}
			});
			return events;
		};
		const ctx: any = {
			cwd,
			isProjectTrusted: () => true,
			model,
			getSystemPrompt: () => "Parent",
			modelRegistry: {
				find: () => model,
				getAll: () => [model],
				getAvailable: () => [model],
				hasConfiguredAuth: () => true,
				getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }),
				streamSimple: stream,
				stream: stream,
			},
		};
		const result = await runAgent(ctx, "hook-test", "first prompt", {
			pi: { exec: async () => ({ code: 1, stdout: "", stderr: "" }) },
		});
		expect(result.failure).toBeUndefined();
		expect(seenPayloads[0]).toMatchObject({ extensionMarker: "users=1 first=true" });
	});
});
