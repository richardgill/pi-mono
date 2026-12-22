// The keeper of this Pi's mcp.json (`pi-file.ts`) on a test host with the mcp, secrets and environments plugins,
// against fake MCP servers, its file's states published by the test (a config reader's stand-in: `ServerRuntime.config`
// for `mcp.json`, every other file absent): a kept HTTP server connects after its first make; on a fresh Pi a stdio
// entry waits for This device while an HTTP one applies, and applies once This device is made, with no edit of the
// file; an address changed and changed back (A → B → A) whose B write meets the newer state at its commit is refused
// there, the sign-in at A kept; a change of a server whose stored data is missing is reported not applied. A kept
// server is let in as its entry says: its headers sent (a command's output, resolved on the server at each connect; a
// changed entry starts it over), a command that fails is its problem without the command or what it printed, an
// `Authorization` header of its own answered 401 is a failure (no ask to sign in, no sign-in started); and it signs in
// with its entry's pre-registered client at an authorization server that registers none, returning to the entry's
// fixed loopback address, the address pasted from a browser elsewhere, its refreshes using that client too.

import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type FolderPath,
	type FollowObserver,
	type JsonValue,
	type PiRoamPrincipal,
	type PluginFacet,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import {
	type ConfigReport,
	type ConfigState,
	OneThing,
	ServerRuntime,
	thingIdFor,
} from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import {
	builtInPlugin,
	type KindServer,
	kindServer,
	pluginFacet,
	serveConfigFiles,
	standInConfig,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { eventually } from "../../../test/until.ts";
import { McpServerKind, type McpStatus } from "../contract.ts";
import { McpFile } from "../own.server.ts";
import { mcpPlugin } from "../plugin.ts";
import mcpServer from "../server.ts";
import { McpStore } from "../store.ts";
import { type HttpMcp, httpMcp } from "./http-server.ts";
import { browse, oauthMcp } from "./oauth-server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The fake server as a program. */
const PROGRAM = fileURLToPath(new URL("./stdio-server.ts", import.meta.url));

/** The file's states as the test publishes them, its keeper's reports, and how a case steers the fence. */
const FILE = {
	state: undefined as ConfigState<unknown, unknown> | undefined,
	observers: new Set<FollowObserver<unknown>>(),
	reports: [] as ConfigReport[],
	/** Asked at each fence check of the file (`current`) before it answers: a case's hook. */
	onCurrent: undefined as ((generation: number) => void) | undefined,
};

/** Publishes the file's next state: this Pi's layer with `servers` as its `mcpServers`, the admin's absent. */
function publish(servers: Readonly<Record<string, JsonValue>>): number {
	const generation = (FILE.state?.generation ?? 0) + 1;
	FILE.state = {
		name: McpFile.name,
		generation,
		layers: { admin: { kind: "absent" }, pi: { kind: "read", value: { mcpServers: servers }, sources: [] } },
		problems: [],
	};
	// A state is JSON: what the reader gives every follower.
	for (const observer of FILE.observers)
		observer.advance(
			{ kind: "value", value: FILE.state, ops: [["r", FILE.state as unknown as JsonValue]], retired: false },
			context,
		);
	return generation;
}

/** The keeper's last report of generation `generation`, once its `name` record passes `done`. */
function reported(generation: number, name: string, done: (status: string | undefined) => boolean) {
	return eventually(
		() => FILE.reports.findLast((report) => report.generation === generation),
		(report) => report !== undefined && done(report.entries.find(({ at }) => at === `/mcpServers/${name}`)?.status),
	);
}

let k: KindServer<typeof McpServerKind> | undefined;
let dir: string;
let home: FolderPath;
let http: HttpMcp;

beforeEach(async () => {
	dir = await realpath(await mkdtemp(join(tmpdir(), "pi-roam-mcp-keeper-")));
	home = dir as FolderPath;
	FILE.state = undefined;
	FILE.observers.clear();
	FILE.reports.length = 0;
	FILE.onCurrent = undefined;
	publish({});
	http = await httpMcp();
});

afterEach(async () => {
	try {
		await k?.close();
	} finally {
		k = undefined;
		await http.close();
		await rm(dir, { recursive: true, force: true });
	}
});

/** The base's runtime: the machine, folders, and the config reader with this case's `mcp.json` (see `FILE`). */
function runtime(): PluginFacet<PiRoamPrincipal> {
	const base = standInConfig();
	const config = {
		...base,
		attach: (file: { readonly name: string }) =>
			file.name !== McpFile.name
				? base.attach(file as never)
				: async (observer: FollowObserver<unknown>) => {
						FILE.observers.add(observer);
						return { value: FILE.state, detach: () => void FILE.observers.delete(observer) };
					},
		current: (name: string, generation: number) => {
			if (name !== McpFile.name) return base.current(name, generation);
			FILE.onCurrent?.(generation);
			return generation === FILE.state!.generation;
		},
		report: (name: string, report: ConfigReport) => {
			if (name !== McpFile.name) return base.report(name, report);
			if (report.generation !== FILE.state!.generation) return false;
			FILE.reports.push(report);
			return true;
		},
	};
	return {
		name: "pi.server",
		facet: defineFacet((host) => {
			serveConfigFiles(host);
			host.serve(ServerRuntime, {
				compose: () =>
					({
						machine: { user: "ann", hostname: "test" },
						config,
						dataDir: dir,
						stateDir: dir,
						home,
						// Read when used: This device's connection holds its thing through this host's root.
						get host() {
							return k?.host;
						},
					}) as unknown as ServerRuntime,
			});
		}),
	};
}

/** The environments plugin's server facet as a host loads it. */
const environments = () => pluginFacet(builtInPlugin("environments"), "server", context);

/**
 * Starts the test host; with `fresh`, the environments plugin loaded without its code (a fresh Pi whose This device
 * isn't made yet: no kind registered, nothing seeded) until a reload gives it.
 */
async function start(fresh = false): Promise<KindServer<typeof McpServerKind>> {
	const real = await environments();
	k = await kindServer({ name: mcpPlugin.name, root: ROOT, server: mcpServer }, McpServerKind, context, [
		runtime(),
		await pluginFacet(builtInPlugin("secrets"), "server", context),
		fresh ? { name: real.name, facet: defineFacet(() => {}) } : real,
		// The sign-ins and their flows.
		await pluginFacet(builtInPlugin("auth"), "server", context),
	]);
	return k;
}

/** The kept server of `name`. */
const idOf = (name: string) => thingIdFor(k!.pi, McpServerKind, name);

describe("this Pi's mcp.json, kept", () => {
	it("connects a kept HTTP server after its first make", async () => {
		const k = await start();
		const g = publish({ web: { url: http.url } });
		await reported(g, "web", (status) => status === "applied");
		const ann = await k.person("Ann");
		const status = await k.holding(ann, k.pi, idOf("web"), async (ref, ctx) =>
			until(withTicks(ref, "read")!.status, (now: McpStatus) => now.kind === "connected", within("connected", ctx)),
		);
		assert.equal(status.kind, "connected");
		assert.ok(http.connects() > 0, "the server was reached");
	});

	it("A → B → A: B's write meeting the newer state at its commit is refused, the sign-in at A kept", async () => {
		const k = await start();
		const A = `${http.url}?a`;
		const B = `${http.url}?b`;
		const g1 = publish({ web: { url: A } });
		await reported(g1, "web", (status) => status === "applied");
		const thing = idOf("web");
		const store = await k.host.get(McpStore, {}, context);
		assert.equal(await store.setToken({ server: thing as never, token: "t1", url: A }, context), true);
		let g3: number | undefined;
		let checks = 0;
		// The second fence check of B's generation is `McpStore.setTransport`'s, at its commit (the first is the pass's
		// guard before it publishes): the file goes back to A right then.
		FILE.onCurrent = (generation) => {
			if (generation !== g2 || ++checks !== 2) return;
			FILE.onCurrent = undefined;
			g3 = publish({ web: { url: A } });
		};
		const g2 = publish({ web: { url: B } });
		await eventually(
			() => g3,
			(now) => now !== undefined,
		);
		await reported(g3!, "web", (status) => status === "applied");
		const stored = await store.servers.get(thing as never, context);
		assert.deepEqual([stored?.transport, stored?.token], [{ kind: "http", url: A }, "t1"], "B never written");
		assert.equal(
			FILE.reports.some((report) => report.generation === g2),
			false,
			"B's pass reports nothing",
		);
	});

	it("reports a change of a server whose stored data is missing as not applied", async () => {
		const k = await start();
		const g1 = publish({ web: { url: `${http.url}?a` } });
		await reported(g1, "web", (status) => status === "applied");
		await (await k.host.get(McpStore, {}, context)).clear({ server: idOf("web") as never }, context);
		const g2 = publish({ web: { url: `${http.url}?b` } });
		const report = await reported(g2, "web", (status) => status !== undefined);
		assert.equal(
			report!.entries.find(({ at }) => at === "/mcpServers/web")?.status,
			"not-applied",
			"a missing document is no success",
		);
		assert.equal(
			await (await k.host.get(McpStore, {}, context)).servers.get(idOf("web") as never, context),
			undefined,
		);
	});

	it("on a fresh Pi a stdio entry waits for This device while an HTTP one applies; This device made, it applies", async () => {
		const k = await start(true);
		const g = publish({
			web: { url: http.url },
			tool: { command: process.execPath, args: [PROGRAM], cwd: home },
		});
		const waiting = await reported(g, "tool", (status) => status === "waiting");
		assert.equal(waiting!.entries.find(({ at }) => at === "/mcpServers/web")?.status, "applied");
		assert.match(waiting!.entries.find(({ at }) => at === "/mcpServers/tool")!.text, /This device isn't set up yet/);
		// The environments plugin's code arrives: This device is made, a wake of the keeper with no edit of the file.
		const real = await environments();
		await k.world.reload(real.name, context, real.facet);
		await reported(g, "tool", (status) => status === "applied");
		const stored = await (await k.host.get(McpStore, {}, context)).servers.get(idOf("tool") as never, context);
		assert.equal(stored?.transport?.kind, "stdio");
	});

	const POSIX = { skip: process.platform === "win32" };

	it(
		"sends a kept server's headers, a command's output resolved at each connect; a changed entry starts it over",
		POSIX,
		async () => {
			const k = await start();
			http.requireBearer("t1");
			const g = publish({
				web: { url: http.url, headers: { Authorization: "!printf 'Bearer t1'", "X-Team": "a$$b" } },
			});
			await reported(g, "web", (status) => status === "applied");
			const ann = await k.person("Ann");
			await k.holding(ann, k.pi, idOf("web"), async (ref, ctx) => {
				const read = withTicks(ref, "read")!;
				await until(read.status, (now: McpStatus) => now.kind === "connected", within("connected", ctx));
				assert.ok(
					http.headers().some((headers) => headers["x-team"] === "a$b"),
					"a literal as written, `$$` a `$`",
				);
				// An edit that leaves how it is let in as it was keeps the connection.
				const connects = http.connects();
				const entry = { url: http.url, headers: { Authorization: "!printf 'Bearer t1'", "X-Team": "a$$b" } };
				await reported(
					publish({ web: { ...entry, description: "edited" } }),
					"web",
					(status) => status === "applied",
				);
				assert.equal(http.connects(), connects, "not connected again");
				http.requireBearer("t2");
				const g2 = publish({ web: { url: http.url, headers: { Authorization: "!printf 'Bearer t2'" } } });
				await reported(g2, "web", (status) => status === "applied");
				await eventually(
					() => http.authorizations(),
					(sent) => sent.includes("Bearer t2"),
				);
				await until(read.status, (now: McpStatus) => now.kind === "connected", within("connected again", ctx));
			});
		},
	);

	it("says a header's failing command is its problem, without the command or its output", POSIX, async () => {
		const k = await start();
		const g = publish({ web: { url: http.url, headers: { Authorization: "!echo m4rk; exit 3" } } });
		await reported(g, "web", (status) => status === "applied");
		const ann = await k.person("Ann");
		const status = await k.holding(ann, k.pi, idOf("web"), async (ref, ctx) =>
			until(withTicks(ref, "read")!.status, (now: McpStatus) => now.kind === "failed", within("failed", ctx)),
		);
		assert.ok(status.kind === "failed");
		assert.equal(status.problem.message.key, "headerCommandFailed");
		assert.equal(status.problem.details, "it exited with code 3");
		assert.equal(http.connects(), 0, "nothing reached the server");
	});

	it("an Authorization header of its own, in any case, answered 401 is a failure, and no sign-in starts", async () => {
		const k = await start();
		http.requireBearer("right");
		const g = publish({ web: { url: http.url, headers: { authorization: "Bearer wrong" } } });
		await reported(g, "web", (status) => status === "applied");
		const ann = await k.person("Ann");
		const sign = await k.host.get(CredentialSignIns, { person: ann.person }, context);
		try {
			await k.holding(ann, k.pi, idOf("web"), async (ref, ctx) => {
				const edit = withTicks(ref, "edit")!;
				const failed = await until(edit.status, (now: McpStatus) => now.kind === "failed", within("failed", ctx));
				assert.ok(failed.kind === "failed");
				assert.equal(failed.problem.message.key, "httpStatus");
				await edit.startSignIn({ method: "oauth" }, ctx);
			});
			const ended = await until(sign.attempt, (attempt) => attempt?.status === "ended", within("refused", context));
			assert.ok(ended?.status === "ended");
			assert.deepEqual(ended.failure.said, {
				kind: "theirs",
				text: "Its entry in mcp.json sets the Authorization header Pi sends, so Pi doesn't sign in to it.",
			});
		} finally {
			sign.release();
		}
	});

	const refusedSignIns = [
		{
			name: "its client secret's command fails",
			clientSecret: "!exit 4",
			taken: false,
			text: "The command for the OAuth client secret in mcp.json failed. Check it, then sign in again.",
		},
		{
			name: "its fixed return address's port is taken on Pi's machine",
			clientSecret: "!printf s3cret",
			taken: true,
			text: "Pi couldn't listen at the return address mcp.json sets (its port is in use on Pi's machine). Try again once it's free.",
		},
	];
	for (const { name, clientSecret, taken, text } of refusedSignIns) {
		it(`ends a sign-in when ${name}`, POSIX, async () => {
			const port = await freePort();
			const callbackUrl = `http://localhost:${port}/callback`;
			const fake = await oauthMcp({ client: { id: "app", secret: "s3cret", redirect: callbackUrl } });
			const holder = createServer();
			if (taken) await new Promise<void>((resolve) => holder.listen(port, "localhost", resolve));
			try {
				const k = await start();
				const g = publish({ app: { url: fake.url, oauth: { clientId: "app", clientSecret, callbackUrl } } });
				await reported(g, "app", (status) => status === "applied");
				const ann = await k.person("Ann");
				const sign = await k.host.get(CredentialSignIns, { person: ann.person }, context);
				try {
					await k.holding(ann, k.pi, idOf("app"), async (ref, ctx) => {
						const edit = withTicks(ref, "edit")!;
						await until(edit.status, (now: McpStatus) => now.kind === "signIn", within("the sign-in asked", ctx));
						await edit.startSignIn({ method: "oauth" }, ctx);
					});
					const ended = await until(
						sign.attempt,
						(attempt) => attempt?.status === "ended",
						within("ended", context),
					);
					assert.ok(ended?.status === "ended");
					assert.deepEqual(ended.failure.said, { kind: "theirs", text });
					assert.deepEqual(fake.authorizations(), [], "the browser was never sent");
				} finally {
					sign.release();
				}
			} finally {
				holder.close();
				await fake.close();
			}
		});
	}

	it(
		"signs in with its entry's pre-registered client at its fixed return address, pasted from a browser elsewhere",
		POSIX,
		async () => {
			const callbackUrl = `http://localhost:${await freePort()}/callback`;
			const client = { id: "slack-app", secret: "s3cret", redirect: callbackUrl };
			const fake = await oauthMcp({ client });
			try {
				const k = await start();
				const vault = await k.host.get(OneThing, { kind: FileVaultKind.name }, context);
				await until(vault.thing, (thing) => thing !== "", within("the file vault", context));
				vault.release();
				const oauth = { clientId: client.id, clientSecret: "!printf s3cret", callbackUrl };
				const g = publish({ slack: { url: fake.url, oauth } });
				await reported(g, "slack", (status) => status === "applied");
				const ann = await k.person("Ann");
				const sign = await k.host.get(CredentialSignIns, { person: ann.person }, context);
				try {
					await k.holding(ann, k.pi, idOf("slack"), async (ref, ctx) => {
						const edit = withTicks(ref, "edit")!;
						await until(edit.status, (now: McpStatus) => now.kind === "signIn", within("the sign-in asked", ctx));
						await edit.startSignIn({ method: "oauth" }, ctx);
						const asking = await until(
							sign.attempt,
							(attempt) => attempt?.status === "working" && attempt.prompt !== null,
							within("the address to open", ctx),
						);
						assert.ok(asking?.status === "working" && asking.prompt !== null);
						const opened = asking.notices.find((notice) => notice.type === "auth_url");
						assert.ok(opened?.type === "auth_url");
						// The browser elsewhere ends on the fixed address, which doesn't open there: the person pastes it.
						await sign.answer({ prompt: asking.prompt.prompt, value: await browse(opened.url) }, ctx);
						const done = await until(
							sign.attempt,
							(attempt) => attempt?.status === "done" || attempt?.status === "ended",
							within("the sign-in's end", ctx),
						);
						assert.equal(done?.status, "done");
						await edit.signIn({ attempt: done!.attempt }, ctx);
						await until(edit.status, (now: McpStatus) => now.kind === "connected", within("connected", ctx));
						assert.deepEqual(fake.authorizations(), [{ client: client.id, redirect: callbackUrl }]);
						assert.equal(fake.registrationRequests(), 0, "no client registered");
						// The access token runs out: the refresh names the entry's client and its secret.
						fake.expire();
						await edit.reconnect(ctx);
						await eventually(
							() => fake.refreshes(),
							(refreshes) => refreshes === 1,
						);
						await until(edit.status, (now: McpStatus) => now.kind === "connected", within("refreshed", ctx));
					});
				} finally {
					sign.release();
				}
			} finally {
				await fake.close();
			}
		},
	);
});

/** A port no server listens on now. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}
