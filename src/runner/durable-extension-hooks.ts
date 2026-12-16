import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import {
	defineExtension,
	type GenerationHooks,
	GenerationTask,
	hook,
	type Registry,
} from "@earendil-works/pi-durable";

interface ExtensionRunnerLike {
	hasHandlers?(event: string): boolean;
	emitContext?(messages: AgentMessage[]): Promise<AgentMessage[]>;
	emitBeforeProviderRequest?(payload: unknown): Promise<unknown>;
}

export interface DurableExtensionHookBridgeOptions {
	registry: Registry;
	extensionRunner: ExtensionRunnerLike | undefined;
	/** Flush committed durable transcript entries into the bound Pi session before handlers inspect it. */
	syncSession: () => Promise<void>;
}

/**
 * Bridge Pi's request-time extension hooks into the durable generation path.
 * The durable runner owns provider traffic, so it must invoke the same two
 * transforms Pi's native session runner does before sending a request.
 */
export function installDurableExtensionHookBridge(options: DurableExtensionHookBridgeOptions): void {
	const { registry, extensionRunner, syncSession } = options;
	const runner = extensionRunner;
	const emitContext = runner?.emitContext?.bind(runner);
	const emitBeforeProviderRequest = runner?.emitBeforeProviderRequest?.bind(runner);
	const hasContext = emitContext !== undefined
		&& (runner?.hasHandlers?.("context") === true || runner?.hasHandlers?.("context_with_system") === true);
	const hasProviderRequest = emitBeforeProviderRequest !== undefined
		&& runner?.hasHandlers?.("before_provider_request") === true;
	if (!hasContext && !hasProviderRequest) return;

	const hooks: Partial<GenerationHooks> = {};
	if (hasContext || hasProviderRequest) {
		hooks.beforeRequest = async ({ messages }) => {
			await syncSession();
			if (!hasContext) return { messages: messages as unknown as readonly Message[] };
			const transformed = await emitContext(messages as unknown as AgentMessage[]);
			return { messages: transformed as unknown as readonly Message[] };
		};
	}
	if (hasProviderRequest) {
		hooks.beforeProviderRequest = async ({ payload }) => ({
			payload: await emitBeforeProviderRequest(payload),
		});
	}

	registry.install(defineExtension({
		name: "pi-extension-hooks",
		hooks: [hook(GenerationTask, hooks)],
	}));
}
