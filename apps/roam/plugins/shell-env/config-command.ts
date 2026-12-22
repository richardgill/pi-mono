// A configured value's command (`"!command"`: a key or header value in models.json or an owner's key value, a header
// value or an OAuth client secret in this Pi's mcp.json), run for one use through the one runner (`runProgram`):
// `/bin/sh -c <command>` (Windows: `cmd.exe /d /s /c`), in the server user's home folder, with the server's
// environment, for at most 10 seconds (pi's), its output bounded to 64 KiB and trimmed (empty: a failure, as pi), what
// it wrote to its errors dropped. One run per use, nothing shared between uses (pi's rule: a rotating or single-use
// output stays right). Its output never leaves memory and no failure says the command or what it printed.

import { homedir } from "node:os";
import { type ProgramFailed, type ProgramTexts, runProgram } from "./run-program.ts";

/** What a command's run came to: its output, why it gave none, or that its use ended first. */
export type CommandResult =
	| { readonly kind: "value"; readonly value: string }
	| { readonly kind: "failed"; readonly why: CommandFailure }
	| { readonly kind: "stopped" };

/** Why a command gave no value: its exit code, it could not start, ran too long, printed too much, or printed nothing. */
export type CommandFailure =
	| { readonly kind: "exit"; readonly code: number | null }
	| { readonly kind: "start" | "long" | "much" | "empty" };

/** How long a configured value's command may run (pi's). */
const COMMAND_TIMEOUT_MS = 10_000;

/** How much a configured value's command may print on each output. */
const COMMAND_MAX_BYTES = 64 * 1024;

/** The runner's texts, each telling one failure apart (no command or output in any). */
const TEXTS: ProgramTexts = {
	start: "shell-env: a configured value's command could not start",
	long: "shell-env: a configured value's command took too long",
	much: "shell-env: a configured value's command printed too much",
	stopped: "shell-env: a configured value's command was stopped",
};

/** Runs configured value command `command` for one use; `signal` (the use's) kills it when it ends first. */
export async function runConfigCommand(command: string, signal: AbortSignal): Promise<CommandResult> {
	const [file, args] =
		process.platform === "win32" ? ["cmd.exe", ["/d", "/s", "/c", command]] : ["/bin/sh", ["-c", command]];
	try {
		const output = await runProgram(file, args, {
			env: process.env,
			cwd: homedir(),
			timeoutMs: COMMAND_TIMEOUT_MS,
			maxBytes: COMMAND_MAX_BYTES,
			signal,
			texts: TEXTS,
		});
		if (output.code !== 0) return { kind: "failed", why: { kind: "exit", code: output.code } };
		const value = output.stdout.toString("utf8").trim();
		return value === "" ? { kind: "failed", why: { kind: "empty" } } : { kind: "value", value };
	} catch (error) {
		// The runner rejects with a `ProgramFailed` only.
		const { reason } = error as ProgramFailed;
		return reason === "stopped" ? { kind: "stopped" } : { kind: "failed", why: { kind: reason } };
	}
}
