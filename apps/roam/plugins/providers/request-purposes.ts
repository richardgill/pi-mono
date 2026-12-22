// What a chat request is for, told to the plugins' payload rewrites (`PayloadRequest.purpose`) on a session's worker.
// Durable sends a conversation's turns and its compactions' summaries through the held providers, and cache warming its
// refreshes; none says which it is, so this module watches Durable's hooks:
// - a turn: Durable runs its `beforeProviderRequest` hooks inside the request's own `onPayload`. The held provider runs
//   that callback inside `ownPayload`, which keeps a slot in async context the hook marks: only a turn's own payload
//   hook reaches it, whatever other request runs meanwhile.
// - a compaction: its `beforeCompact` hook names the conversation; its summary goes with the conversation's provider
//   session id (Durable's `ProviderDoc`), which only Durable sends. A request carrying a compacted conversation's
//   provider session id that is no turn is its summary. One resumed after the worker restarted runs no `beforeCompact`
//   in this worker: its summary is `other`.
// - a refresh: cache warming knows its own (`CacheWarming.refreshes`).

import { AsyncLocalStorage } from "node:async_hooks";
import type { Api, Model } from "@earendil-works/pi-roam/v1";
import {
	CompactionTask,
	type Extension,
	GenerationTask,
	hook,
	ProviderDoc,
	type StreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import type { PayloadPurpose } from "./contract.worker.ts";

/** A request's own payload hook run (`ownPayload`): the payload it answered, and whether it was a conversation's turn. */
export type OwnPayload = { readonly payload: unknown; readonly turn: boolean };

/**
 * Runs a request's own payload hook `own` (Durable's `beforeProviderRequest` hooks, for a conversation's turn) on
 * `payload`: the payload it answered (`undefined` keeps it) and whether Durable's hooks ran in it (`RequestPurposes`'
 * hook marks the slot).
 */
export async function ownPayload(
	own: StreamOptions["onPayload"],
	payload: unknown,
	model: Model<Api>,
): Promise<OwnPayload> {
	if (own === undefined) return { payload, turn: false };
	const slot = { turn: false };
	const replaced = await TURN.run(slot, () => own(payload, model));
	return { payload: replaced === undefined ? payload : replaced, turn: slot.turn };
}

/** The slot of the request whose own payload hook runs (`ownPayload`), in its async context. */
const TURN = new AsyncLocalStorage<{ turn: boolean }>();

/**
 * Tells what a request is for, from Durable's hooks (`hooks`, installed with the providers part's) and cache warming's
 * refreshes (`refreshes`). See the file's head.
 */
export class RequestPurposes {
	readonly #refreshes: (signal: AbortSignal | undefined) => boolean;
	/** The provider session ids of the conversations compacted while the worker lives (a few: one per conversation). */
	readonly #compacted = new Set<string>();
	/** Durable's hooks: a turn's payload hook marks its slot; a compaction names its conversation's provider session. */
	readonly hooks: Extension["hooks"];

	/** Purposes, a refresh told by `refreshes` from its signal. */
	constructor(refreshes: (signal: AbortSignal | undefined) => boolean) {
		this.#refreshes = refreshes;
		this.hooks = [
			hook(GenerationTask, {
				beforeProviderRequest: () => {
					const slot = TURN.getStore();
					if (slot !== undefined) slot.turn = true;
					return undefined;
				},
			}),
			hook(CompactionTask, {
				beforeCompact: async (_compaction, api, context) => {
					const provider = await api.snapshot(ProviderDoc, api.conversationId, context);
					if (provider?.sessionId !== undefined) this.#compacted.add(provider.sessionId);
					return undefined;
				},
			}),
		];
	}

	/** What a request with `options` is for, its own payload hook run (`turn`: a conversation's turn ran it). */
	purpose(options: StreamOptions | undefined, turn: boolean): PayloadPurpose {
		if (this.#refreshes(options?.signal)) return "refresh";
		if (turn) return "conversation";
		const sessionId = options?.sessionId;
		return sessionId !== undefined && this.#compacted.has(sessionId) ? "compaction" : "other";
	}
}
