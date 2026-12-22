// How Pi's server is let in at a server kept from this Pi's mcp.json (`kept-access.ts`): a header's command output that
// no request can carry is refused without quoting it; the values sent are taken out of a failure's details; a request
// with configured headers follows a redirect within its origin only; a client with a fixed loopback return never
// returns to Pi's HTTPS address (`httpsReturn`).

import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";
import { redacted, resolvedHeaders, sameOriginFetch, ValueFailed } from "../kept-access.ts";
import { messages } from "../messages.ts";
import { httpsReturn } from "../sign-in-flow.ts";

const never = new AbortController().signal;

describe("a header's command", { skip: process.platform === "win32" }, () => {
	it("gives the header its output, trimmed", async () => {
		const headers = await resolvedHeaders({ headers: { Authorization: "!echo Bearer t1" }, oauth: null }, never);
		assert.deepEqual(headers, { Authorization: "Bearer t1" });
	});

	it("whose output is two lines is refused, without quoting it", async () => {
		const access = { headers: { Authorization: "!printf 'Bearer m4rk1\\nm4rk2'" }, oauth: null };
		const failure = await resolvedHeaders(access, never).then(
			() => assert.fail("refused"),
			(error: unknown) => error,
		);
		assert.ok(failure instanceof ValueFailed);
		assert.equal(failure.problem.message.key, "headerCommandFailed");
		assert.doesNotMatch(`${failure.message} ${failure.problem.details}`, /m4rk/);
	});
});

describe("a failure's details", () => {
	const problem = { message: messages.message("httpStatus", 400), details: "HTTP 400: bad token Bearer s3cret" };
	const cases = [
		{ name: "lose a value sent", values: ["Bearer s3cret"], details: "HTTP 400: bad token [redacted]" },
		{ name: "stay as they are with none sent", values: [], details: problem.details },
		{ name: "ignore an empty value", values: [""], details: problem.details },
	];
	for (const { name, values, details } of cases)
		it(name, () => assert.equal(redacted(problem, values).details, details));
});

describe("a request with configured headers", () => {
	const servers: Server[] = [];
	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
	});

	/** A server answering `answer`, keeping each request's path and headers. */
	async function serve(answer: (path: string) => { status: number; location?: string }) {
		const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
		const server = createServer((request, response) => {
			seen.push({ path: request.url ?? "", headers: request.headers });
			const { status, location } = answer(request.url ?? "");
			response.writeHead(status, location === undefined ? {} : { location }).end();
		});
		servers.push(server);
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
	}

	it("follows a redirect within its origin, and answers one to another server as it is", async () => {
		const elsewhere = await serve(() => ({ status: 200 }));
		const here = await serve((path) => {
			if (path === "/mcp") return { status: 307, location: "/mcp/" };
			if (path === "/away") return { status: 307, location: `${elsewhere.origin}/mcp` };
			return { status: 200 };
		});
		const fetch = sameOriginFetch(`${here.origin}/mcp`);
		const init = { method: "POST", headers: { "X-Api-Key": "k1" }, body: "{}" };
		assert.equal((await fetch(`${here.origin}/mcp`, init)).status, 200);
		assert.deepEqual(
			here.seen.map(({ path, headers }) => [path, headers["x-api-key"]]),
			[
				["/mcp", "k1"],
				["/mcp/", "k1"],
			],
		);
		assert.equal((await fetch(`${here.origin}/away`, init)).status, 307);
		assert.equal(elsewhere.seen.length, 0, "the key never went to another server");
	});
});

describe("the return address", () => {
	const returns = () => undefined;
	const cases = [
		{ name: "is Pi's own from an HTTPS page", oauth: null, https: true },
		{ name: "is Pi's own for a client without a fixed one", oauth: { clientId: "c" }, https: true },
		{
			name: "is the client's fixed one, even from an HTTPS page",
			oauth: { clientId: "c", callbackUrl: "http://localhost:3118/callback" },
			https: false,
		},
		{ name: "is the client's fixed port's", oauth: { clientId: "c", callbackPort: 3118 }, https: false },
	];
	for (const { name, oauth, https } of cases)
		it(name, () => assert.equal(httpsReturn("oauth", "https://pi.example", returns, oauth) !== undefined, https));
});
