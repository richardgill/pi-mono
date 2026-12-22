// A configured value's command (`config-command.ts`) on this machine: its output trimmed is the value, run once per call
// (a counter file), in the server user's home folder; a failing exit, an empty output and a command that can't start
// give no value, said without the command or its output; the use's signal kills a running command.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { runConfigCommand } from "../config-command.ts";

describe("a configured value's command", { skip: process.platform === "win32" }, () => {
	let folder: string;
	const never = new AbortController().signal;

	beforeEach(async () => {
		folder = await mkdtemp(join(tmpdir(), "pi-roam-config-command-"));
	});

	afterEach(async () => {
		await rm(folder, { recursive: true, force: true });
	});

	it("gives its output trimmed, run once per call, in the home folder", async () => {
		const counter = join(folder, "runs");
		const command = `echo x >> '${counter}'; printf '  sk-key\\n'; pwd >&2`;
		assert.deepEqual(await runConfigCommand(command, never), { kind: "value", value: "sk-key" });
		assert.deepEqual(await runConfigCommand(command, never), { kind: "value", value: "sk-key" });
		assert.equal((await readFile(counter, "utf8")).split("\n").filter(Boolean).length, 2);
		assert.deepEqual(await runConfigCommand("pwd", never), { kind: "value", value: homedir() });
	});

	it("gives no value on a failing exit, an empty output or a missing program, saying neither command nor output", async () => {
		assert.deepEqual(await runConfigCommand("echo sk-secret; exit 3", never), {
			kind: "failed",
			why: { kind: "exit", code: 3 },
		});
		assert.deepEqual(await runConfigCommand("printf '  '", never), { kind: "failed", why: { kind: "empty" } });
		const missing = await runConfigCommand("/nonexistent/program", never);
		assert.equal(missing.kind, "failed");
	});

	it("is killed when its use's signal ends", async () => {
		const stop = new AbortController();
		const run = runConfigCommand("sleep 30", stop.signal);
		stop.abort();
		assert.deepEqual(await run, { kind: "stopped" });
	});
});
