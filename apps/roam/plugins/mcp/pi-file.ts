// This Pi's `mcp.json` and its administrator's, kept as MCP server things (`keepThingsFrom`, target §4 "Kept things"):
// one `pi.mcp.server` per entry, in Pi, kept by this plugin from its layer. An entry is checked (`pi-file-config.ts`),
// its stdio folder placed on This device (an entry with one waits while This device isn't set up: its seed's arrival
// is a wake), and its input checked against the kind's before anything is written. A changed entry's thing keeps its
// id, roles and shares: its transport changes through `McpSignIns.setTransport`, the one writer, fenced by the file's
// generation (another address needs signing in again); the thing's name stays as people renamed it. Reasons never quote
// a value.
//
// The keeper is an object of its own (`McpPiFileKeeper`): a kept server's connection and sign-in read how Pi's server is
// let in there (`access`, `kept-access.ts`) from the entry in force and applied, as the newest state holds it.

import {
	arr,
	type Context,
	type Ctx,
	contribute,
	type FacetHost,
	isChordError,
	type JsonValue,
	map,
	type PiRoamPrincipal,
	pathParts,
	type Static,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	type ConfigState,
	configFile,
	KeptDeclaration,
	KeptDeclarations,
	type KeptEntry,
	type KeptFrom,
	keepThingsFrom,
	keptEntry,
	keyedThingId,
	type LayerEntry,
	type LayerValue,
	OneThing,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { McpServerKind, type McpTransport } from "./contract.ts";
import { McpFile, type McpFileSchema, placedTransport } from "./own.server.ts";
import { entryOf, KeptAccess, layerEntriesOf, type PiFileEntry } from "./pi-file-config.ts";
import { mcpPlugin } from "./plugin.ts";
import { McpSignIns } from "./sign-ins.ts";

/** This Pi's mcp.json as its schema reads it: the raw entries by name. */
type McpFileValue = Static<typeof McpFileSchema>;

/** Who places a file's stdio folder: the server (a file's servers are the Pi's). */
const SERVER = { kind: "server" } as const;

/** What a server kept from the file is made by: this plugin. */
const BY = { kind: "plugin", plugin: mcpPlugin.name } as const;

/** This machine's path system: a stdio folder must be a full path in it (This device is this machine). */
const SYSTEM = process.platform === "win32" ? "windows" : "posix";

/**
 * The keeper of this Pi's and its administrator's mcp.json (the file's head): the declarations in force (for policy to
 * judge), and how Pi's server is let in at each kept server whose entry is in force and applied (`access`, by server
 * id). Server code of this plugin only.
 */
export const McpPiFileKeeper = mcpPlugin.local("pi-file-keeper", {
	version: 1,
	params: {},
	members: { declarations: arr(KeptDeclaration), access: map(KeptAccess) },
});

/** Keeps this Pi's and its administrator's mcp.json servers in step, for the host's life (the file's head). */
export function serveMcpPiFile(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(McpPiFileKeeper, (_params, self) => {
		const signIns = self.get(McpSignIns, {});
		const things = self.get(Things, {});
		// This Device's seeded id (`""` on a fresh Pi until it is made): a stdio folder needs it placed.
		const device = self.get(OneThing, { kind: ThisDevice.name }).thing;
		/** Entry `entry` of layer `layer` prepared in Pi (`pi`): placed, its update the store's fenced write. */
		const preparedEntry = async (
			name: string,
			entry: Extract<PiFileEntry, { kind: "server" }>,
			layer: LayerValue<McpFileValue, McpFileValue>["layer"],
			pi: WorkspaceId,
			ctx: Ctx<PiRoamPrincipal>,
			context: Context,
		): Promise<LayerEntry> => {
			const { transport } = entry.input;
			if (transport.kind === "stdio" && transport.folder !== undefined) {
				// A full path in the other system is relative here (`C:/../tmp` on Linux): refused before it is resolved.
				if (pathParts(transport.folder)?.rules.system !== SYSTEM)
					return { kind: "refused", reason: "cwd must be a full path on This device" };
				if (device.value === "") return { kind: "waiting", reason: "This device isn't set up yet" };
			}
			let placed: McpTransport;
			try {
				placed = await placedTransport(transport, pi, SERVER, ctx, context);
			} catch (error) {
				// Cancelled by a newer state: the pass ends quietly.
				if (context.abortSignal?.aborted === true) throw error;
				return { kind: "refused", reason: placementReason(error) };
			}
			const kept: KeptEntry = keptEntry(McpServerKind, {
				key: name,
				name,
				input: entry.input,
				prepared: { transport: placed },
				layer,
				update: async (thing, generation, context) => {
					const writer = { kind: "keeper", keeper: mcpPlugin.name, file: McpFile.name, generation } as const;
					const result = await signIns.setTransport({ server: thing, transport: placed, writer }, context);
					// A live thing whose document is missing is no success: reported not applied.
					if (result === "gone") throw new Error("its stored data is missing");
				},
			});
			const { notApplied } = entry;
			const note =
				notApplied.length === 0
					? undefined
					: `${notApplied.join(" and ")} ${notApplied.length === 1 ? "isn't" : "aren't"} applied to this Pi's servers`;
			return { kind: "entry", entry: kept, ...(note === undefined ? {} : { note }) };
		};
		const kept = keepThingsFrom(self, McpFile, {
			keeper: mcpPlugin.name,
			reporter: mcpPlugin.id("keeper"),
			kinds: [McpServerKind.name],
			dependencies: [device],
			by: async () => BY,
			// Where a server's entry is: its name escaped as a JSON pointer's part (RFC 6901).
			pointer: (name) => `/mcpServers/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`,
			rawEntries: ({ value }) => rawOf(value),
			entries: async (read, ctx, context) => {
				const entries = new Map<string, LayerEntry>();
				const pi = await things.pi({}, context);
				for (const [name, entry] of layerEntriesOf(rawOf(read.value)))
					entries.set(
						name,
						entry.kind === "server" ? await preparedEntry(name, entry, read.layer, pi, ctx, context) : entry,
					);
				return entries;
			},
		});
		const state = self.follow(configFile(self, McpFile).attach);
		// The Pi's id, read once before the object is live: a kept server's id is keyed in it.
		const pi = self.open(
			(context) => things.pi({}, context),
			() => {},
		);
		return {
			declarations: kept.declarations,
			access: self.derive([state, kept.settled, kept.declarations], ([now, settled, declarations]) =>
				accessByServer(now, settled, declarations, pi.value),
			),
		};
	});
	// Policy judges kept makes by the keeper's declarations (`make: "listed"`: the administrator's own entries).
	contribute(host, mcpPlugin.id("kept-declarations"), (self) => {
		self.contribute(KeptDeclarations, self.get(McpPiFileKeeper, {}).declarations);
	});
}

/**
 * How Pi's server is let in at each kept server in the Pi `pi` whose entry is in force and applied (`settled`), by
 * server id: its entry at its declaration's layer in state `now`, checked again (pure: the keeper checked the same
 * entry before it declared it).
 */
function accessByServer(
	now: ConfigState<McpFileValue, McpFileValue>,
	settled: readonly ThingId[],
	declarations: readonly KeptDeclaration[],
	pi: WorkspaceId,
): Record<string, KeptAccess> {
	const applied = new Set(settled);
	const access: Record<string, KeptAccess> = {};
	for (const { kind, key, layer } of declarations) {
		const thing = keyedThingId(pi, { kind: "keyed", thingKind: kind, key });
		if (!applied.has(thing) || (layer !== "admin" && layer !== "pi")) continue;
		const read = now.layers[layer];
		if (read.kind !== "read") continue;
		const raw = rawOf(read.value);
		if (!Object.hasOwn(raw, key)) continue;
		const entry = entryOf(key, raw[key]!);
		if (entry.kind === "server") access[thing] = entry.access;
	}
	return access;
}

/** Whether a thing kept as `kept` says (`Things.keptOf`) is kept by this plugin from this Pi's mcp.json. */
export function keptHere(kept: KeptFrom | null): boolean {
	return kept?.keeper === mcpPlugin.name && kept.file === McpFile.name;
}

/** A layer's raw entries by name. */
function rawOf(value: McpFileValue): Readonly<Record<string, JsonValue>> {
	// The file's reader parsed it from JSON: its raw subtrees are JSON.
	return (value.mcpServers ?? {}) as Readonly<Record<string, JsonValue>>;
}

/**
 * Why a folder couldn't be placed, value-free: the refusal's message key, never its text (it may quote the path). The
 * keeper loop reads a refusal's key the same way for its records; this one says what failed (the folder).
 */
function placementReason(error: unknown): string {
	const key = isChordError(error)
		? (error.details as { readonly message?: { readonly key?: unknown } } | undefined)?.message?.key
		: undefined;
	return typeof key === "string"
		? `its folder can't be used on This device (${key})`
		: "its folder can't be used on This device";
}
