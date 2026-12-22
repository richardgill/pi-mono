// What a chat request is for (`request-purposes.ts`), told to the plugins' payload rewrites through a held provider on a
// real Durable harness (MemoryStorage, a faux provider calling `onPayload` as pi-ai's request code does, on mocked
// timers): a conversation's turns are `conversation`, cache warming's refresh of one `refresh`, a compaction's summary
// `compaction`, a call through `Models` outside them `other`; each with the worker's session.

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	createModels,
	createRegistry,
	defineExtension,
	fauxAssistantMessage,
	fauxProvider,
	Harness,
	MemoryStorage,
} from "@earendil-works/pi-roam/v1/worker";
import type { InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { CacheWarming } from "../cache-warming.ts";
import type { ModelProvider, ProviderId } from "../contract.ts";
import type { PayloadRequest } from "../contract.worker.ts";
import { heldProvider, type Rewrites } from "../held-provider.ts";
import { RequestPurposes } from "../request-purposes.ts";
import { modelsSource } from "./provider-source.ts";

const P = "P" as ProviderId;

const SESSION = ids.session("s1") as SessionId;

let closing: (() => Promise<void>) | undefined;

afterEach(async () => {
	await closing?.();
	closing = undefined;
	mock.timers.reset();
});

/**
 * A harness on a faux model whose 5-minute prompt cache entries warming pays to refresh, with warming's and the
 * purposes' hooks installed, and a payload rewrite recording what each request it sees is for (`seen`, in send order).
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
	const purposes = new RequestPurposes((signal) => warming.refreshes(signal));
	const cost = { input: 80_000, output: 1000, cacheRead: 1000, cacheWrite: 100_000 };
	const faux = fauxProvider({ models: [{ id: "m", contextWindow: 128_000, maxTokens: 4000, cost }] });
	faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage("a detailed answer to the question")));
	const seen: Promise<unknown>[] = [];
	const requests: PayloadRequest[] = [];
	const rewrites: Rewrites = [
		{
			plugin: "test.purposes",
			value: (_payload, _model, request) => {
				requests.push(request);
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
			// pi-ai's request code calls `onPayload` with the body it built, before it sends it.
			streamSimple: (sent, transcript, options) => {
				seen.push(Promise.resolve(options?.onPayload?.({ model: sent.id }, sent)));
				return faux.provider.streamSimple(sent, transcript, options);
			},
		}),
		sent: (stream, request) => warming.sent(stream, request),
		dispatchable: (signal, now, bound, current) => warming.dispatchable(signal, now, bound, current),
		rewrites: () => rewrites,
		purpose: (options, turn) => purposes.purpose(options, turn),
		session: SESSION,
	});
	const models = createModels();
	models.setProvider(provider);
	const registry = createRegistry();
	registry.install(defineExtension({ name: "providers", hooks: [...warming.hooks!, ...purposes.hooks!] }));
	harness = await Harness.open(
		new MemoryStorage(),
		{ models, registry, settings: { compaction: { keepRecentTokens: 1 } } },
		context,
	);
	const opened = harness;
	closing = async () => {
		warming.close();
		await opened.close(context);
	};
	/** What the rewrite was told of each request so far, once its payload hooks ran. */
	const told = async () => {
		await Promise.all(seen);
		return requests.map(({ session, purpose }) => `${purpose} ${session ?? "none"}`);
	};
	return { harness, models, model, told };
}

/** Lets what came due run, `n` turns. */
const turns = async (n: number) => {
	for (let i = 0; i < n; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

describe("what a request is for, on a real harness", () => {
	it("tells a turn, a refresh of it, a compaction's summary and another call apart, with the worker's session", async () => {
		const { harness, models, model, told } = await open();
		const root = await harness.root(context, { agent: { model: { provider: P, modelId: "m" } } });
		for (const content of ["first question", "second question"]) {
			assert.equal((await (await root.submit({ type: "input", content }, context)).wait(context)).status, "done");
		}
		mock.timers.tick(270_000);
		await turns(20);
		await harness.waitForTask(await root.compact(undefined, context), context);
		await models.completeSimple(model, { messages: [{ role: "user", content: "a tool's own call", timestamp: 0 }] });
		assert.deepEqual(
			await told(),
			[
				`conversation ${SESSION}`,
				`conversation ${SESSION}`,
				`refresh ${SESSION}`,
				`compaction ${SESSION}`,
				`other ${SESSION}`,
			],
			"each request told its purpose and session",
		);
	});
});
