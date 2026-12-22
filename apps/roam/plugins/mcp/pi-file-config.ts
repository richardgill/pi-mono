// Checks the entries of this Pi's `mcp.json` (`server/<name>/mcp.json`) and its administrator's, which the server keeps
// as MCP server things (`pi-file.ts`): pi's format, each entry a raw subtree checked here one by one, so one bad entry
// keeps the rest. An entry off (`"enabled": false`) is off whatever else it holds. A server by address may say how Pi's
// server is let in (`KeptAccess`): `headers`, each a value as models.json writes one (a literal, or `"!command"` run on
// the server), and a pre-registered OAuth client (`oauth`: `clientId`, `clientSecret` (a value as a header's),
// `callbackUrl`, `callbackPort`, `scope`), all as pi's mcp.json says them. Refused: what the server kind can't hold yet
// (`auth`, environment variables, the other `oauth` fields), credentials in an address, variables (Pi expands none here:
// a header's value or a client secret reading `$NAME` too), a stdio folder that isn't a full path. `timeout` and
// `protocol` are kept, reported as not applied. Reasons never quote a value (`file-entries.ts`). Pure: placement on
// This device is `pi-file.ts`'s.

import {
	checkValue,
	int,
	isFullPath,
	type JsonValue,
	map,
	nul,
	obj,
	opt,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { validateMcpServerConfig } from "@earendil-works/pi-roam/v1/server";
import { parseConfigValue, resolveTemplate, variablesOf } from "@earendil-works/pi-roam/v1/shell-env";
import { McpServerInput } from "./contract.ts";
import { ADDRESS_CREDENTIALS, carriesCredentials, hasVariable, isObject, UNEXPANDED } from "./file-entries.ts";

/** A kept server's pre-registered OAuth client, as its entry's `oauth` gives it (the fields Pi applies). */
export const KeptOAuth = obj({
	clientId: opt(str()),
	/** A configured value: a literal, or `"!command"` run on the server whenever the secret is used. */
	clientSecret: opt(str()),
	callbackUrl: opt(str()),
	callbackPort: opt(int({ min: 1, max: 65535 })),
	scope: opt(str()),
});

/** A kept server's pre-registered OAuth client (see `KeptOAuth`). */
export type KeptOAuth = Static<typeof KeptOAuth>;

/**
 * How Pi's server is let in at a server kept from this Pi's mcp.json: its headers by name, each a configured value
 * resolved on the server at every connect (pi's `headers`), and its OAuth client (`null`: Pi's own, as for any server).
 * Server memory only: never stored, never sent to a page or a worker.
 */
export const KeptAccess = obj({ headers: map(str()), oauth: union([KeptOAuth, nul()]) });

/** How Pi's server is let in at a kept server (see `KeptAccess`). */
export type KeptAccess = Static<typeof KeptAccess>;

/** A server's access when its entry says nothing of it: no headers, Pi's own OAuth client. */
export const NO_ACCESS: KeptAccess = { headers: {}, oauth: null };

/** What this Pi's (or its administrator's) `mcp.json` says of one server, checked (see the file's head). */
export type PiFileEntry =
	/**
	 * A server to keep: its make's input (a stdio folder as typed), how Pi's server is let in there, and the fields it
	 * has that the kind doesn't apply.
	 */
	| {
			readonly kind: "server";
			readonly input: McpServerInput;
			readonly access: KeptAccess;
			readonly notApplied: readonly ("timeout" | "protocol")[];
	  }
	/** Off in the file. */
	| { readonly kind: "disabled" }
	/** Refused: why, value-free. */
	| { readonly kind: "refused"; readonly reason: string };

/** Why a field the server kind has no place for is refused. */
const UNSUPPORTED = "provider sign-ins and environment variables aren't supported in this Pi's mcp.json yet";

/** Fields the server kind can't hold, and why each is refused. */
const REFUSED_FIELDS: readonly (readonly [string, string])[] = [
	["auth", UNSUPPORTED],
	["env", UNSUPPORTED],
	["runOn", "a server of this Pi's mcp.json runs on This device"],
	["shared", "a server of this Pi's mcp.json is the Pi's: every session uses it"],
];

/** The longest name a kept server's key takes (`Things.make`'s bound). */
const KEY_MAX = 200;

/** Each server of a layer's `mcpServers` (`servers`, raw by name) checked (see the file's head), by name. */
export function layerEntriesOf(servers: Readonly<Record<string, JsonValue>>): ReadonlyMap<string, PiFileEntry> {
	const entries = new Map<string, PiFileEntry>();
	for (const [name, raw] of Object.entries(servers)) entries.set(name, entryOf(name, raw));
	return entries;
}

/** The `oauth` fields Pi doesn't apply yet: an entry naming one is refused rather than signing in another way. */
const UNSUPPORTED_OAUTH = ["clientName", "clientRegistration", "authServerMetadataUrl"] as const;

/** Server `name`'s entry `raw` checked. */
export function entryOf(name: string, raw: JsonValue): PiFileEntry {
	const refused = (reason: string): PiFileEntry => ({ kind: "refused", reason });
	if (!isObject(raw)) return refused("an entry must be an object");
	// A valid off never leaves a connection running because of a field the kind can't hold.
	if (raw.enabled === false) return { kind: "disabled" };
	if (raw.enabled !== undefined && raw.enabled !== true) return refused("enabled must be true or false");
	// The name is the kept server's key: bounded as every thing's key is.
	if (name.length > KEY_MAX) return refused(`a server's name is at most ${KEY_MAX} characters`);
	for (const [field, why] of REFUSED_FIELDS)
		if (raw[field] !== undefined) return refused(`"${field}" is refused: ${why}`);
	const result = validateMcpServerConfig(name, raw);
	if (result.kind === "invalid") return refused(result.error);
	const transport = transportOf(result);
	if (transport.kind === "refused") return refused(transport.reason);
	const access = checkedAccess(result);
	if (access.kind === "refused") return refused(access.reason);
	const input: McpServerInput = { transport: transport.transport };
	const failed = checkValue(McpServerInput, input);
	if (failed !== undefined) return refused(`not a server this Pi can keep (${failed})`);
	const notApplied = (["timeout", "protocol"] as const).filter((field) => raw[field] !== undefined);
	return { kind: "server", input, access: access.access, notApplied };
}

/** Why a configured value reading a variable is refused. */
const READS_VARIABLE = `reads a variable, which this Pi's mcp.json doesn't resolve; write "!command" instead`;

/** How Pi's server is let in at the server of an entry pi-mcp checked (`KeptAccess`), or why it is refused. */
function checkedAccess(
	result: Exclude<ReturnType<typeof validateMcpServerConfig>, { kind: "invalid" }>,
): { readonly kind: "access"; readonly access: KeptAccess } | { readonly kind: "refused"; readonly reason: string } {
	const refused = (reason: string) => ({ kind: "refused", reason }) as const;
	if (result.kind === "stdio") {
		const { headers, oauth } = result.config;
		if (headers !== undefined || oauth !== undefined)
			return refused(`"headers" and "oauth" apply only to a server with "url"`);
		return { kind: "access", access: NO_ACCESS };
	}
	const { headers = {}, oauth } = result.config;
	for (const [name, text] of Object.entries(headers)) {
		if (!isHeaderName(name)) return refused("a header's name isn't one a request can carry");
		const ref = parseConfigValue(text);
		if (variablesOf(ref).length > 0) return refused(`a header's value ${READS_VARIABLE}`);
		const literal = ref.kind === "template" ? resolveTemplate(ref.parts, () => undefined) : undefined;
		if (literal?.kind === "value" && !isHeaderValue(literal.value))
			return refused("a header's value isn't one line a request can carry");
	}
	if (oauth === undefined) return { kind: "access", access: { headers, oauth: null } };
	const unsupported = UNSUPPORTED_OAUTH.find((field) => oauth[field] !== undefined);
	if (unsupported !== undefined) return refused(`"oauth.${unsupported}" isn't supported in this Pi's mcp.json yet`);
	const { clientId, clientSecret, callbackUrl, callbackPort, scope } = oauth;
	if (clientId !== undefined && clientId.trim() === "") return refused("oauth.clientId must not be empty");
	if (clientSecret !== undefined && clientId === undefined) return refused("oauth.clientSecret needs oauth.clientId");
	if (clientSecret !== undefined && variablesOf(parseConfigValue(clientSecret)).length > 0)
		return refused(`oauth.clientSecret ${READS_VARIABLE}`);
	const kept: KeptOAuth = {
		...(clientId === undefined ? {} : { clientId }),
		...(clientSecret === undefined ? {} : { clientSecret }),
		...(callbackUrl === undefined ? {} : { callbackUrl }),
		...(callbackPort === undefined ? {} : { callbackPort }),
		...(scope === undefined ? {} : { scope }),
	};
	return { kind: "access", access: { headers, oauth: kept } };
}

/** Whether `name` is a header name a request can carry (an HTTP token). */
function isHeaderName(name: string): boolean {
	return /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name);
}

/** Whether `value` is a header value a request can carry: one line, no NUL, nothing fetch refuses. */
export function isHeaderValue(value: string): boolean {
	if (/[\r\n\0]/.test(value)) return false;
	try {
		new Headers([["x-check", value]]);
		return true;
	} catch {
		return false;
	}
}

/** A transport as a make takes it, or why an entry is refused. */
type Checked =
	| { readonly kind: "transport"; readonly transport: McpServerInput["transport"] }
	| { readonly kind: "refused"; readonly reason: string };

/** The transport of an entry pi-mcp checked: its address, or its program with a folder that is a full path. */
function transportOf(result: Exclude<ReturnType<typeof validateMcpServerConfig>, { kind: "invalid" }>): Checked {
	if (result.kind === "http") {
		const { url } = result.config;
		if (hasVariable(url)) return { kind: "refused", reason: `${UNEXPANDED} (in the address)` };
		if (carriesCredentials(url))
			return { kind: "refused", reason: `${ADDRESS_CREDENTIALS}: sign in in the app instead` };
		return { kind: "transport", transport: { kind: "http", url } };
	}
	const { command, args = [], cwd } = result.config;
	for (const word of [command, ...args, ...(cwd === undefined ? [] : [cwd])])
		if (hasVariable(word))
			return { kind: "refused", reason: `${UNEXPANDED} (in the command, its arguments or its folder)` };
	if (cwd !== undefined && !isFullPath(cwd))
		return { kind: "refused", reason: "cwd must be a full path: the server has no folder to resolve it against" };
	return {
		kind: "transport",
		transport: { kind: "stdio", command, args, ...(cwd === undefined ? {} : { folder: cwd }) },
	};
}
