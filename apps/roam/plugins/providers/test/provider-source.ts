// A held provider's definitions over a list of models, for the tests of a held provider of another plugin's kind (one
// whose requests aren't bound to a revision): each model as defined, none to wait for, no other API's request code, no
// payload rewrites, session `s1` and every request `other` (no Durable hook installed, no warming, no harness); and the
// requests' calls of a test with no warming (`UNHOOKED`).

import type { Api, Model } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { HeldRequests, ProviderSource, Rewrites } from "../held-provider.ts";
import { RequestPurposes } from "../request-purposes.ts";

/** No plugin's payload rewrite: one value, as a registry keeps its value while its contributions are the same. */
export const NO_REWRITES: Rewrites = [];

/** The session of the tests' held providers. */
export const SESSION = ids.session("s1");

/** Purposes with no hook installed, no warming and no harness: every request `other`. */
const UNTOLD = new RequestPurposes({ refreshes: () => false, harness: () => undefined });

/** The definitions a held provider reads, `models` now. */
export function modelsSource(
	models: () => readonly Model<Api>[],
): Pick<
	ProviderSource,
	"models" | "allModels" | "definition" | "redefined" | "streams" | "rewrites" | "ownPayload" | "session"
> {
	return {
		models,
		allModels: models,
		definition: (_provider, id) => {
			const model = models().find((one) => one.id === id);
			return model === undefined ? undefined : { kind: "plain" as const, model };
		},
		redefined: async () => {},
		streams: (api) => {
			throw new Error(`no request code for ${api} in this test`);
		},
		rewrites: () => NO_REWRITES,
		ownPayload: (options, payload, model) => UNTOLD.ownPayload(options, payload, model),
		session: SESSION,
	};
}

/** A held provider's requests with no warming (none remembered, every one dispatched) and no rewrites. */
export const UNHOOKED: HeldRequests = {
	sent: () => {},
	dispatchable: () => true,
	rewrites: () => NO_REWRITES,
	ownPayload: (options, payload, model) => UNTOLD.ownPayload(options, payload, model),
	session: SESSION,
};
