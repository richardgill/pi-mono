// What a chat request is for (`request-purposes.ts`), told to the plugins' payload rewrites through a held provider on a
// real Durable harness (MemoryStorage, a faux provider whose request code awaits `onPayload` before it sends, as pi-ai's
// does, on mocked timers): a conversation's turns are `conversation` (also after a compaction), cache warming's refresh
// of one `refresh`, a compaction's summary `compaction`; a call through `Models` is `other`, also one made inside a
// turn's own payload hook with a payload hook of its own, one with the conversation's provider session id and a payload
// hook of its own while its compaction runs, and one shaped as a summary once no compaction runs. Each is told the
// worker's session.

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	createModels,
	createRegistry,
	defineExtension,
	fauxAssistantMessage,
	fauxProvider,
	GenerationTask,
	Harness,
	hook,
	lazyStream,
	MemoryStorage,
	ProviderDoc,
} from "@earendil-works/pi-roam/v1/worker";
import type { InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { CacheWarming } from "../cache-warming.ts";
import type { ModelProvider, ProviderId } from "../contract.ts";
import type { PayloadPurpose } from "../contract.worker.ts";
import { heldProvider, type Rewrites } from "../held-provider.ts";
import { RequestPurposes } from "../request-purposes.ts";
import { modelsSource, SESSION } from "./provider-source.ts";

const P = "P" as ProviderId;

let closing: (() => Promise<void>) | undefined;

afterEach(async () => {
	await closing?.();
	closing = undefined;
	mock.timers.reset();
});

/**
 * A harness on a faux model whose 5-minute prompt cache entries warming pays to refresh, with warming's and the
 * purposes' hooks installed, a plugin's `beforeProviderRequest` hook calling `Models` with a payload hook of its own at
 * the first turn, a payload rewrite recording what each request is for (`told`, in the order the rewrites ran), and a
 * compaction's summary answered once `release` is called.
 */
async function open() {
	mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
	let harness: Harness | undefined;
	const warming = new CacheWarming({
		warm: () => true,
		harness: () => harness,
		models: () => models,
		busy: () => {},
	});
	const purposes = new RequestPurposes({ refreshes: (signal) => warming.refreshes(signal), harness: () => harness });
	const cost = { input: 80_000, output: 1000, cacheRead: 1000, cacheWrite: 100_000 };
	const faux = fauxProvider({ models: [{ id: "m", contextWindow: 128_000, maxTokens: 4000, cost }] });
	faux.setResponses(Array.from({ length: 12 }, () => fauxAssistantMessage("a detailed answer to the question")));
	const told: string[] = [];
	const summary = Promise.withResolvers<void>();
	const rewrites: Rewrites = [
		{
			plugin: "test.purposes",
			value: (_payload, _model, request) => {
				told.push(`${request.purpose} ${request.session}`);
				return undefined;
			},
		},
	];
	const model = { ...faux.getModel(), provider: "P", promptCache: { short: 300 } };
	const held = {
		thing: "P",
		kind: "test.recording",
		ref: {
			info: { value: { providerName: "Recording" } },
			promptCache: { value: { retention: "short", warm: true } },
			authorize: async () => ({ auth: { apiKey: "faux" } }),
		},
	} as unknown as InterfaceHeld<typeof ModelProvider>;
	const provider = heldProvider(held, {
		...modelsSource(() => [model]),
		code: async () => ({
			...faux.provider,
			// pi-ai's request code calls `onPayload` with the body it built and sends what it answers.
			streamSimple: (sent, transcript, options) =>
				lazyStream(
					sent,
					async () => {
						await options?.onPayload?.({ model: sent.id }, sent);
						// A compaction's summary (Durable's system prompt first) answers once the case lets it: its compaction
						// runs until then.
						if (transcript.messages[0]?.role === "system") await summary.promise;
						return faux.provider.streamSimple(sent, transcript, options);
					},
					undefined,
					options?.signal,
				),
		}),
		sent: (stream, request) => warming.sent(stream, request),
		dispatchable: (signal, now, bound, current) => warming.dispatchable(signal, now, bound, current),
		rewrites: () => rewrites,
		ownPayload: (options, payload, sent) => purposes.ownPayload(options, payload, sent),
	});
	const models = createModels();
	models.setProvider(provider);
	let nested = false;
	const registry = createRegistry();
	registry.install(
		defineExtension({
			name: "test.nested",
			hooks: [
				hook(GenerationTask, {
					beforeProviderRequest: async () => {
						if (nested) return undefined;
						nested = true;
						const messages = [{ role: "user" as const, content: "a hook's own call", timestamp: 0 }];
						await models.completeSimple(model, { messages }, { onPayload: () => undefined });
						return undefined;
					},
				}),
			],
		}),
	);
	registry.install(defineExtension({ name: "providers", hooks: [...warming.hooks, ...purposes.hooks] }));
	const settings = { compaction: { keepRecentTokens: 1 } };
	harness = await Harness.open(new MemoryStorage(), { models, registry, settings }, context);
	const opened = harness;
	closing = async () => {
		warming.close();
		await opened.close(context);
	};
	return { harness, models, model, told, release: summary.resolve };
}

/** Lets what came due run until `told` holds `count` requests (at most 200 turns). */
async function until(told: readonly string[], count: number): Promise<void> {
	for (let i = 0; i < 200 && told.length < count; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** A request's purpose, told with the worker's session. */
const as = (purpose: PayloadPurpose) => `${purpose} ${SESSION}`;

describe("what a request is for, on a real harness", () => {
	it("tells a turn, a refresh of it, a compaction's summary and other calls apart, with the worker's session", async () => {
		const { harness, models, model, told, release } = await open();
		const root = await harness.root(context, { agent: { model: { provider: P, modelId: "m" } } });
		const ask = async (content: string) =>
			assert.equal((await (await root.submit({ type: "input", content }, context)).wait(context)).status, "done");
		await ask("first question");
		await ask("second question");
		mock.timers.tick(270_000);
		await until(told, 4);
		const provider = await harness.snapshot(ProviderDoc, root.id, context);
		const messages = [{ role: "user" as const, content: "a tool's own call", timestamp: 0 }];
		const compaction = await root.compact(undefined, context);
		await until(told, 5);
		// While the compaction runs: a call with the conversation's provider session id and a payload hook of its own.
		const ownHook = { sessionId: provider!.sessionId, cacheRetention: "none" as const, onPayload: () => undefined };
		await models.completeSimple(model, { messages }, ownHook);
		release();
		await harness.waitForTask(compaction, context);
		await ask("a question after the compaction");
		// A call shaped as Durable's summary (the conversation's provider session id, no cache), with no compaction running.
		await models.completeSimple(model, { messages }, { sessionId: provider!.sessionId, cacheRetention: "none" });
		assert.deepEqual(
			told,
			[
				as("other"),
				as("conversation"),
				as("conversation"),
				as("refresh"),
				as("compaction"),
				as("other"),
				as("conversation"),
				as("other"),
			],
			"each request told its purpose and session",
		);
	});
});
