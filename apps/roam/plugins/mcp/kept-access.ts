// How Pi's server is let in at a server kept from this Pi's mcp.json (`KeptAccess`), resolved for one use on the
// server: its headers and its OAuth client's secret, each a configured value as models.json writes one (`"!command"`
// run once per use through shell-env's runner, a literal as written), sent only with the server's own requests: never
// stored, never on a page or a worker, and taken out of any failure's details (a server's answer may echo them). A
// configured `Authorization` header replaces Pi's sign-in there, as in pi (a 401 then asks for no sign-in). A command
// that gives no usable value is the connection's problem, value-free. The connection (`connection.ts`) and the sign-in
// flow (`sign-in-flow.ts`) read the access from the keeper (`McpPiFileKeeper.access`).

import type { Problem } from "@earendil-works/pi-roam/v1";
import type { McpOAuthSettings } from "@earendil-works/pi-roam/v1/server";
import { type CommandFailure, runConfigCommand } from "@earendil-works/pi-roam/v1/server/shell-env";
import { parseConfigValue, resolveTemplate } from "@earendil-works/pi-roam/v1/shell-env";
import { messages } from "./messages.ts";
import { isHeaderValue, type KeptAccess, type KeptOAuth } from "./pi-file-config.ts";

/** A configured value that gave no usable value: the connection's problem, never quoting the command or its output. */
export class ValueFailed extends Error {
	readonly problem: Problem;

	constructor(problem: Problem) {
		super(`mcp: a configured value in mcp.json failed: ${problem.details}`);
		this.problem = problem;
	}
}

/** Whether `access` sends an `Authorization` header of its own: then Pi signs in no other way there (pi's rule). */
export function authorizes({ headers }: KeptAccess): boolean {
	return Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
}

/** Whether `a` and `b` let Pi's server in the same way, field by field. */
export function sameAccess(a: KeptAccess, b: KeptAccess): boolean {
	return (
		sameEntries(a.headers, b.headers) &&
		(a.oauth === null || b.oauth === null ? a.oauth === b.oauth : sameEntries(a.oauth, b.oauth))
	);
}

/** Whether two records of strings and numbers hold the same entries. */
function sameEntries(
	a: Readonly<Record<string, string | number>>,
	b: Readonly<Record<string, string | number>>,
): boolean {
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

/** `access`'s headers resolved for one connect; rejects with `ValueFailed`, or `signal`'s reason once it ends. */
export async function resolvedHeaders(access: KeptAccess, signal: AbortSignal): Promise<Record<string, string>> {
	const resolved: Record<string, string> = {};
	for (const [header, text] of Object.entries(access.headers)) {
		const failed = (details: string) =>
			new ValueFailed({ message: messages.message("headerCommandFailed", header), details });
		const value = await resolvedValue(text, failed, signal);
		// A command's output that no request can carry (a second line): refused here, since fetch's refusal quotes it.
		if (!isHeaderValue(value)) throw failed("its output isn't one line a header can carry");
		resolved[header] = value;
	}
	return resolved;
}

/** `oauth` as pi-mcp's client settings for one use (a sign-in, a connect's refreshes), its secret resolved. */
export async function oauthSettings(oauth: KeptOAuth | null, signal: AbortSignal): Promise<McpOAuthSettings> {
	if (oauth === null) return {};
	const { clientSecret, ...rest } = oauth;
	if (clientSecret === undefined) return rest;
	const failed = (details: string) => new ValueFailed({ message: messages.message("secretCommandFailed"), details });
	return { ...rest, clientSecret: await resolvedValue(clientSecret, failed, signal) };
}

/**
 * Whether `oauth` fixes where the browser returns (a client registered with that loopback address): then the sign-in
 * returns there, never to Pi's own address.
 */
export function fixedReturn(oauth: Pick<KeptOAuth, "callbackUrl" | "callbackPort"> | null): boolean {
	return oauth?.callbackUrl !== undefined || oauth?.callbackPort !== undefined;
}

/** `problem` with every value of `values` (resolved headers) taken out of its details: a server may echo them. */
export function redacted(problem: Problem, values: readonly string[]): Problem {
	let { details } = problem;
	for (const value of values) if (value !== "") details = details.replaceAll(value, "[redacted]");
	return details === problem.details ? problem : { ...problem, details };
}

/** Configured value `text` for one use: a command run once (`signal` kills it), else the text as written. */
async function resolvedValue(
	text: string,
	failed: (details: string) => ValueFailed,
	signal: AbortSignal,
): Promise<string> {
	const ref = parseConfigValue(text);
	if (ref.kind === "template") {
		const resolved = resolveTemplate(ref.parts, () => undefined);
		// The keeper refuses a value reading a variable: a template here is literal text and escapes only.
		if (resolved.kind === "missing") throw failed("it reads a variable");
		return resolved.value;
	}
	const run = await runConfigCommand(ref.command, signal);
	if (run.kind === "value") return run.value;
	if (run.kind === "stopped") throw signal.reason;
	throw failed(reasonOf(run.why));
}

/** Why a command gave no value, in words that never quote it. */
function reasonOf(why: CommandFailure): string {
	switch (why.kind) {
		case "exit":
			return why.code === null ? "it was killed" : `it exited with code ${why.code}`;
		case "start":
			return "it couldn't start";
		case "long":
			return "it ran longer than 10 seconds";
		case "much":
			return "it printed more than 64 KiB";
		case "empty":
			return "it printed nothing";
	}
}

/** How many redirects within its origin a request with configured headers follows. */
const MAX_REDIRECTS = 5;

/**
 * `fetch` for the requests of a server reached with configured headers at `url`: a redirect (307, 308, which keep
 * the request as it was) is followed only within `url`'s origin, since fetch drops only `Authorization` on the way to
 * another server; any other redirect is answered as it is (the connection's failure, its status said).
 */
export function sameOriginFetch(url: string): (input: string | URL, init?: RequestInit) => Promise<Response> {
	const { origin } = new URL(url);
	return async (input, init) => {
		let target = new URL(input);
		for (let hop = 0; ; hop++) {
			const response = await fetch(target, { ...init, redirect: "manual" });
			const location = response.headers.get("location");
			if ((response.status !== 307 && response.status !== 308) || location === null || hop === MAX_REDIRECTS)
				return response;
			const next = new URL(location, target);
			if (next.origin !== origin) return response;
			await response.body?.cancel();
			target = next;
		}
	};
}
