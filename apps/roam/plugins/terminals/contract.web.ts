// The terminals plugin's web contract (`@earendil-works/pi-roam/v1/web/terminals`): its side entry's token, and the
// hook that opens a terminal in it. Another page part (a tool card's "Open window N") opens a terminal beside the
// conversation through the token; another plugin's command (a key that opens an editor) opens a new terminal running a
// command through `useOpenTerminal`, which New terminal uses too.
//
// `useOpenTerminal` offers an open only where New is: once the session's terminals are held, where it works is known
// and the person may use its machine there (`Terminals.open` checks the machine rule again); outside a session area
// (`useSessionSide()` none) there is no pane to show it in, so none either. The terminal opens at the default size in
// the page's light or dark; the page showing it sizes it.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { plugin, type Result, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { TerminalId } from "./contract.ts";
import { DEFAULT_SIZE, Terminals } from "./own.ts";
import { useSessionWhere } from "./session-location.ts";
import { startAt } from "./start-at.ts";
import { schemeOf } from "./terminal-theme.ts";

/** The plugin's names on the page: its side entry's token. */
const terminalsWeb = plugin("pi.terminals");

/** The Terminals pane, a side entry of `SessionParts` showing one terminal (none: the session's newest running one). */
export const TerminalsPane = terminalsWeb.sidePart<TerminalId | undefined>("pane");

/** What a new terminal opens with (`useOpenTerminal`); all left out, a shell where the session works, as New's. */
export type TerminalOpening = {
	/** A command line typed into the shell once its prompt is out, with Enter (`nvim`, `npm run dev`). */
	readonly command?: string;
	/** The folder it starts in: relative to where the session works, or full; never from `~`. */
	readonly cwd?: string;
	/** Its name in the Terminals pane (the agents' `window` takes it too): short, one line. */
	readonly name?: string;
};

/**
 * Opens a terminal as `opening` says and shows it in the Terminals pane: its id, or the refusal in the reader's words.
 * A command handler answers it as is, so a refusal shows as the command's failure notice.
 */
export type TerminalOpener = (opening?: TerminalOpening) => Promise<Result<TerminalId>>;

/**
 * Opens new terminals in session `session` where it works, each shown in the Terminals pane of the session area around
 * the caller; `undefined` while that can't be done (see the file's head).
 */
export function useOpenTerminal(session: SessionId): TerminalOpener | undefined {
	const hold = useHeld(Terminals, { session }, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const where = useSessionWhere(session);
	const machines = useMachines(session);
	const side = useSessionSide();
	const terminals = held?.plain;
	if (terminals === undefined || side === undefined || where.kind !== "somewhere") return undefined;
	const { location } = where;
	const usable =
		machines.kind === "ready" &&
		machines.rows.some((row) => row.machine === location.machine && row.access === "use");
	if (!usable) return undefined;
	return ({ command, cwd, name } = {}) =>
		action.run(async (ctx) => {
			const opening = { at: startAt(location, cwd), size: DEFAULT_SIZE, scheme: schemeOf(document.documentElement) };
			const { terminal } = await terminals.open(
				{ ...opening, ...(command === undefined ? {} : { command }), ...(name === undefined ? {} : { name }) },
				ctx,
			);
			side.open(TerminalsPane, terminal);
			return terminal;
		});
}

/** A hold reading no member: the session's terminals for their `open`. */
const NO_READ = [] as const;
