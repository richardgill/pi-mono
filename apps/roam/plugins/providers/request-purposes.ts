// What a chat request is for, told to the plugins' payload rewrites (`PayloadRequest.purpose`, defined in the contract)
// on a session's worker. Durable sends a conversation's turns and its compactions' summaries through the held providers,
// and cache warming its refreshes; none says which it is:
// - a refresh: cache warming knows its own (`CacheWarming.refreshes`).
// - a turn: Durable runs its `beforeProviderRequest` hooks inside the request's own `onPayload`. `ownPayload` runs that
//   callback with a slot of its own in async context, which this module's hook marks: only that request's own payload
//   hook reaches it, whatever other request runs meanwhile.
// - a compaction's summary: Durable's request has no payload hook, no prompt cache and the conversation's provider
//   session id (Durable's `ProviderDoc`). Such a request is the summary while a compaction of a conversation with that
//   id is running in the session's harness, read from the harness when the request is made: a compaction resumed after
//   a restart or a reload is one too.

import { AsyncLocalStorage } from "node:async_hooks";
import { type Api, BACKGROUND_CONTEXT, type Model, reportError, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	CompactionTask,
	type Extension,
	GenerationTask,
	type Harness,
	hook,
	ProviderDoc,
	type StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import type { PayloadPurpose } from "./contract.worker.ts";

/** A request's own payload hook run (`RequestPurposes.ownPayload`): the payload it answered, and what the request is for. */
export type OwnPayload = { readonly payload: unknown; readonly purpose: PayloadPurpose };

/** What purposes read outside themselves: cache warming's refreshes and the session's open harness. */
export type PurposesHost = {
	/** Whether a request with `signal` is a refresh of cache warming's. */
	refreshes(signal: AbortSignal | undefined): boolean;
	/** The session's Durable harness (`undefined`: not open, or closing). */
	harness(): Harness | undefined;
};

/** Tells what a request is for from Durable's hook (`hooks`), cache warming and the open harness: see the file's head. */
export class RequestPurposes {
	readonly #host: PurposesHost;
	/** The slot of the request whose own payload hook runs, in its async context. */
	readonly #turns = new AsyncLocalStorage<{ turn: boolean }>();
	/** Durable's hook: a turn's payload hook marks its request's slot. */
	readonly hooks: NonNullable<Extension["hooks"]>;

	/** Purposes over `host`. */
	constructor(host: PurposesHost) {
		this.#host = host;
		this.hooks = [
			hook(GenerationTask, {
				beforeProviderRequest: () => {
					const slot = this.#turns.getStore();
					if (slot !== undefined) slot.turn = true;
					return undefined;
				},
			}),
		];
	}

	/**
	 * Runs the own payload hook of a request with `options` on `payload` (Durable's `beforeProviderRequest` hooks, for a
	 * conversation's turn): the payload it answered (`undefined` keeps it), and what the request is for.
	 */
	async ownPayload(options: StreamOptions | undefined, payload: unknown, model: Model<Api>): Promise<OwnPayload> {
		const own = options?.onPayload;
		const slot = { turn: false };
		const replaced = own === undefined ? undefined : await this.#turns.run(slot, () => own(payload, model));
		return { payload: replaced === undefined ? payload : replaced, purpose: await this.#purpose(options, slot.turn) };
	}

	/** What a request with `options` is for, its own payload hook run (`turn`: a conversation's turn ran it). */
	async #purpose(options: StreamOptions | undefined, turn: boolean): Promise<PayloadPurpose> {
		if (this.#host.refreshes(options?.signal)) return "refresh";
		if (turn) return "conversation";
		return (await this.#summary(options)) ? "compaction" : "other";
	}

	/**
	 * Whether a request with `options` is a compaction's summary: Durable's summary request (no payload hook, no prompt
	 * cache, a provider session id) while a compaction of the conversation with that provider session id runs. Read under
	 * the request's signal; a read that fails (a harness closing meanwhile refuses them) tells no summary: the label never
	 * fails the request.
	 */
	async #summary(options: StreamOptions | undefined): Promise<boolean> {
		const harness = this.#host.harness();
		const sessionId = options?.sessionId;
		if (harness === undefined || sessionId === undefined) return false;
		if (options?.onPayload !== undefined || options?.cacheRetention !== "none") return false;
		const signal = options.signal;
		const context = signal === undefined ? BACKGROUND_CONTEXT : withAbortSignal(signal, BACKGROUND_CONTEXT);
		try {
			const { tasks } = await harness.inspect(context);
			for (const { record, state } of tasks) {
				if (record.kind !== CompactionTask.definition.name || state.kind !== "running") continue;
				const provider = await harness.snapshot(ProviderDoc, record.conversationId, context);
				if (provider?.sessionId === sessionId) return true;
			}
			return false;
		} catch (error) {
			signal?.throwIfAborted();
			if (this.#host.harness() === harness)
				reportError("providers: telling a compaction's summary", error, BACKGROUND_CONTEXT);
			return false;
		}
	}
}
