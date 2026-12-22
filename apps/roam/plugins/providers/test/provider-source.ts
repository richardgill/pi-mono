// A held provider's definitions over a list of models, for the tests of a held provider of another plugin's kind (one
// whose requests aren't bound to a revision): each model as defined, none to wait for, no other API's request code, no
// payload rewrites, no session and every request `other`; and the requests' calls of a test with no warming
// (`UNHOOKED`).

import type { Api, Model } from "@earendil-works/pi-roam/v1";
import type { HeldRequests, ProviderSource, Rewrites } from "../held-provider.ts";

/** No plugin's payload rewrite: one value, as a registry keeps its value while its contributions are the same. */
export const NO_REWRITES: Rewrites = [];

/** The definitions a held provider reads, `models` now. */
export function modelsSource(
	models: () => readonly Model<Api>[],
): Pick<
	ProviderSource,
	"models" | "allModels" | "definition" | "redefined" | "streams" | "rewrites" | "purpose" | "session"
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
		purpose: () => "other",
		session: undefined,
	};
}

/** A held provider's requests with no warming (none remembered, every one dispatched), rewrites or session. */
export const UNHOOKED: HeldRequests = {
	sent: () => {},
	dispatchable: () => true,
	rewrites: () => NO_REWRITES,
	purpose: () => "other",
	session: undefined,
};
