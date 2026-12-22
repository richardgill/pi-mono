// The providers plugin's contract for worker facets (`@earendil-works/pi-roam/v1/worker/providers`, target §7, §19).
// Each model provider kind's request code, keyed by kind: a held model provider gets a provider only when its kind has
// an entry here, and the code loads at its first request. The session's image and classifier models (`TypedModels`),
// for another plugin's tools: listed and fetched for a call, then called through the harness's `Models`. The plugins'
// rewrites of a chat request's provider payload (`PayloadRewrites`).

import type { Api, Context, KindName, Model, Provider, SessionId, TableItem } from "@earendil-works/pi-roam/v1";
import type { ModelTypeMap } from "@earendil-works/pi-roam/v1/worker";
import type { ModelId, ProviderId, TypedModelType, TypedProviderRows } from "./contract.ts";
import { providersPlugin } from "./plugin.ts";

/** A model provider kind's request code: its kind's name and how to load pi-ai's provider that makes its requests. */
export type ModelProviderRequests = { readonly kind: KindName; load(): Promise<Provider> };

/** The request code by kind name: one entry per kind; the first by plugin name wins, a duplicate is reported. */
export const ModelProviderCode = providersPlugin.registry<
	readonly ModelProviderRequests[],
	ReadonlyMap<KindName, TableItem<ModelProviderRequests>>
>("code", { version: 1 });

/**
 * The image and classifier models the session's agents may use: `list` answers them by provider (`SessionModels.typed`,
 * filtered by `query` as the chat list is); `model` fetches one for a call, as pi-ai's model under its model provider's
 * id, what `Models.generateImages` and `Models.classify` of the harness take. `model` is refused for a provider not held
 * with Use, a model it doesn't offer, and one of another type (`pi.providers.not-offered`; another type's message says
 * which it is), and while the session's models are still loading (`pi.providers.loading`).
 */
export type TypedModelAccess = {
	list(type: TypedModelType, query: string | undefined, context: Context): Promise<TypedProviderRows[]>;
	model<T extends TypedModelType>(
		provider: ProviderId,
		model: ModelId,
		type: T,
		context: Context,
	): Promise<ModelTypeMap[T]>;
};

/** The session's image and classifier models (see `TypedModelAccess`); `undefined` until the providers part is up. */
export const TypedModels = providersPlugin.registry<TypedModelAccess, TypedModelAccess | undefined>("typed-models", {
	version: 1,
});

/**
 * A rewrite of a chat request's provider payload: pi-ai's `onPayload`, told what the request is for. `payload` is the
 * request body in the format of `model.api` (Anthropic's Messages, OpenAI's Responses, ...), as pi-ai built it and the
 * rewrites before this one left it, read only: a change is a new body answered, never one made in place. `model` is
 * the model as the request code sends it (pi-ai's provider id, the address it goes to) without its headers; the key is
 * never in any argument. Answers the body to send, or `undefined` to keep it. A rewrite of two parameters ignores
 * `request`.
 */
export type PayloadRewrite = (
	payload: unknown,
	model: Model<Api>,
	request: PayloadRequest,
) => unknown | Promise<unknown>;

/** What a request a payload rewrite sees is for: its session and why it is sent. */
export type PayloadRequest = {
	/** The session the request is for, when there is one: the session whose worker sends it. */
	readonly session?: SessionId;
	readonly purpose: PayloadPurpose;
};

/**
 * Why a request is sent: `conversation`, a turn of one of the session's conversations (its agents' and subagents'
 * requests, retries included); `refresh`, a prompt cache refresh repeating one, which a rewrite treats as that turn so
 * the cache is hit; `compaction`, Durable's summary of a conversation's compaction (manual or automatic, resumed and
 * retried ones included); `other`, anything else: another plugin's call through the harness's `Models`, a plugin's
 * own summary for a compaction among them. A call shaped as Durable's summary (the conversation's provider session id,
 * no prompt cache, no payload hook) made while that conversation's compaction runs is told `compaction` too; a turn
 * made while the providers plugin is applied anew may be told `other`.
 */
export type PayloadPurpose = "conversation" | "refresh" | "compaction" | "other";

/**
 * Every plugin's payload rewrite, in plugin order (`self.contribute(PayloadRewrites, rewrite)` from a worker facet).
 * Each chat request of every held model provider goes through them in turn, after the request's own `onPayload`
 * (Durable's `beforeProviderRequest` hooks): a conversation's requests, a compaction's summary, a prompt cache refresh
 * and another plugin's calls through the harness's `Models`. Read as each request is made: a plugin applied anew
 * rewrites the next one, and a refresh is sent only through the same rewrites as the request it repeats. A rewrite
 * that throws is reported and skipped; one still pending when its request is aborted is no longer waited for.
 */
export const PayloadRewrites = providersPlugin.registry<PayloadRewrite, readonly TableItem<PayloadRewrite>[]>(
	"payload-rewrites",
	{ version: 1 },
);
