// This Pi's `mcp.json` entries checked (`pi-file-config.ts`): each row of what an entry may hold (an HTTP server, a
// stdio one with a full folder, `enabled: false` whatever else the entry holds, `timeout` and `protocol` kept but not
// applied, `description` ignored, a server by address's headers and OAuth client kept as written) and every refusal
// (provider sign-ins, environment variables, the `oauth` fields Pi doesn't apply, headers or `oauth` on a program, a
// header or client secret reading a variable, an address with credentials, a variable, a relative folder, a bad
// `enabled`, a name longer than a key, what pi-mcp or the kind's input refuses), one bad entry keeping the rest; no
// reason quotes a value.

// biome-ignore-all lint/suspicious/noTemplateCurlyInString: pi's grammar reads `${NAME}` in plain strings: the cases are those texts.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type KeptAccess, layerEntriesOf, NO_ACCESS, type PiFileEntry } from "../pi-file-config.ts";

/** The entries of `servers`, by name. */
function entries(servers: Record<string, unknown>): Record<string, PiFileEntry> {
	// The test's entries are JSON.
	return Object.fromEntries(layerEntriesOf(servers as never));
}

/** Entry `entry`'s reason when refused. */
function reason(entry: PiFileEntry | undefined): string {
	assert.equal(entry?.kind, "refused");
	return entry.kind === "refused" ? entry.reason : "";
}

describe("this Pi's mcp.json entries", () => {
	it("keeps an HTTP server, a stdio one without a folder and one with a full folder", () => {
		const got = entries({
			linear: { url: "https://mcp.linear.app/mcp", description: "ignored" },
			bare: { command: "tool" },
		});
		assert.deepEqual(got.linear, {
			kind: "server",
			input: { transport: { kind: "http", url: "https://mcp.linear.app/mcp" } },
			access: NO_ACCESS,
			notApplied: [],
		});
		assert.deepEqual(got.bare?.kind === "server" ? got.bare.input : undefined, {
			transport: { kind: "stdio", command: "tool", args: [] },
		});
		const folder = entries({ files: { command: "npx", args: ["-y", "server"], cwd: "/srv/files" } }).files;
		assert.deepEqual(folder?.kind === "server" ? folder.input : undefined, {
			transport: { kind: "stdio", command: "npx", args: ["-y", "server"], folder: "/srv/files" },
		});
	});

	const accessCases: readonly { readonly name: string; readonly entry: object; readonly access: KeptAccess }[] = [
		{
			name: "headers as written: a command, a literal, escapes",
			entry: { headers: { Authorization: "!echo Bearer $(get-token)", "X-Team": "a$$b" } },
			access: { headers: { Authorization: "!echo Bearer $(get-token)", "X-Team": "a$$b" }, oauth: null },
		},
		{
			name: "a pre-registered client with its return address",
			entry: { oauth: { clientId: "c1", callbackUrl: "http://localhost:3118/callback" } },
			access: { headers: {}, oauth: { clientId: "c1", callbackUrl: "http://localhost:3118/callback" } },
		},
		{
			name: "a client's secret as a command, its port and scope",
			entry: { oauth: { clientId: "c1", clientSecret: "!pass slack", callbackPort: 3118, scope: "search:read" } },
			access: {
				headers: {},
				oauth: { clientId: "c1", clientSecret: "!pass slack", callbackPort: 3118, scope: "search:read" },
			},
		},
	];
	for (const { name, entry, access } of accessCases) {
		it(`keeps how Pi's server is let in: ${name}`, () => {
			const got = entries({ web: { url: "https://example.com/mcp", ...entry } }).web;
			assert.deepEqual(got?.kind === "server" ? got.access : undefined, access);
		});
	}

	it("keeps `timeout` and `protocol`, noting they aren't applied", () => {
		const got = entries({ slow: { url: "https://example.com/mcp", timeout: 30, protocol: "auto" } }).slow;
		assert.deepEqual(got?.kind === "server" ? got.notApplied : undefined, ["timeout", "protocol"]);
	});

	it("turns an entry with `enabled: false` off whatever else it holds; `enabled` must be a boolean", () => {
		const got = entries({
			off: { url: "https://example.com/mcp", enabled: false, headers: { Authorization: "x" } },
			on: { url: "https://example.com/mcp", enabled: true },
			odd: { url: "https://example.com/mcp", enabled: "no" },
		});
		assert.deepEqual(got.off, { kind: "disabled" });
		assert.equal(got.on?.kind, "server");
		assert.equal(reason(got.odd), "enabled must be true or false");
	});

	it("refuses what the kind can't hold, credentials, variables, a relative folder and a name it can't key; the rest is kept", () => {
		const got = entries({
			auth: { url: "https://example.com/mcp", auth: { provider: "radius" } },
			env: { command: "a", env: { A: "b" } },
			headerVariable: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
			headerDollar: { url: "https://example.com/mcp", headers: { Authorization: "Bearer $TOKEN" } },
			secretVariable: { url: "https://example.com/mcp", oauth: { clientId: "c", clientSecret: "$SECRET" } },
			clientName: { url: "https://example.com/mcp", oauth: { clientName: "Pi" } },
			registration: { url: "https://example.com/mcp", oauth: { clientRegistration: "dcr" } },
			metadata: { url: "https://example.com/mcp", oauth: { authServerMetadataUrl: "https://example.com/meta" } },
			remoteReturn: {
				url: "https://example.com/mcp",
				oauth: { clientId: "c", callbackUrl: "https://pi.example/cb" },
			},
			programHeaders: { command: "a", headers: { A: "b" } },
			programOAuth: { command: "a", oauth: { clientId: "c" } },
			emptyClient: { url: "https://example.com/mcp", oauth: { clientId: " " } },
			secretAlone: { url: "https://example.com/mcp", oauth: { clientSecret: "!pass x" } },
			headerName: { url: "https://example.com/mcp", headers: { "X Token": "a" } },
			headerLines: { url: "https://example.com/mcp", headers: { "X-Token": "a\nb" } },
			userinfo: { url: "https://user:pass@example.com/mcp" },
			variable: { url: `https://example.com/\${PATH}` },
			argument: { command: "a", args: [`\${KEY}`] },
			relative: { command: "a", cwd: "work" },
			home: { command: "a", cwd: "~/work" },
			notAnObject: "https://example.com",
			neither: { description: "x" },
			sse: { url: "https://example.com/mcp", type: "sse" },
			"files/a~b": { command: "npx" },
			["x".repeat(201)]: { command: "npx" },
			kept: { url: "https://example.com/mcp" },
		});
		for (const name of ["auth", "env"]) assert.match(reason(got[name]), /aren't supported in this Pi's mcp.json yet/);
		for (const name of ["headerVariable", "headerDollar", "secretVariable"])
			assert.match(reason(got[name]), /reads a variable/, name);
		for (const name of ["clientName", "registration", "metadata"])
			assert.match(reason(got[name]), /^"oauth\.\w+" isn't supported in this Pi's mcp.json yet$/, name);
		assert.match(reason(got.remoteReturn), /callbackUrl must be an http URI on localhost/, "pi-mcp's own check");
		assert.equal(reason(got.emptyClient), "oauth.clientId must not be empty");
		assert.equal(reason(got.secretAlone), "oauth.clientSecret needs oauth.clientId");
		assert.match(reason(got.headerName), /header's name isn't one a request can carry/);
		assert.match(reason(got.headerLines), /header's value isn't one line/);
		for (const name of ["programHeaders", "programOAuth"])
			assert.match(reason(got[name]), /apply only to a server with "url"/, name);
		assert.match(reason(got.userinfo), /carries credentials/);
		for (const name of ["variable", "argument"]) assert.match(reason(got[name]), /expands no variables/);
		for (const name of ["relative", "home"]) assert.match(reason(got[name]), /full path/);
		for (const name of ["notAnObject", "neither", "sse", "files/a~b"]) assert.equal(got[name]?.kind, "refused", name);
		assert.equal(got["x".repeat(201)]?.kind, "refused", "a name longer than a key refused");
		assert.match(reason(got["x".repeat(201)]), /at most 200 characters/);
		assert.equal(got.kept?.kind, "server");
	});

	it("has no entries for an empty `mcpServers`", () => {
		assert.equal(layerEntriesOf({}).size, 0);
	});

	it("quotes no value in a reason: an address, a program, its arguments, its folder, a header or an environment value", () => {
		const got = layerEntriesOf({
			a: { url: "https://u:m4rk1@example.com/mcp?key=m4rk2" },
			b: { url: `https://example.com/mcp?key=m4rk3\${X}` },
			c: { command: `/opt/m4rk4/\${BIN}` },
			d: { command: "a", args: [`--key=m4rk5\${KEY}`] },
			e: { command: "a", cwd: "m4rk6/work" },
			f: { url: "https://example.com/mcp", headers: { Authorization: "Bearer m4rk7$TOKEN" } },
			g: { command: "a", env: { TOKEN: "m4rk8" } },
			h: { url: "https://example.com/mcp", enabled: "m4rk9" },
			i: { url: `https://example.com/${"m4rk0".repeat(500)}` },
		});
		for (const [name, entry] of got) {
			assert.equal(entry.kind, "refused", name);
			assert.doesNotMatch(entry.kind === "refused" ? entry.reason : "", /m4rk/, name);
		}
	});
});
