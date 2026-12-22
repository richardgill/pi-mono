// The terminals plugin's web contract (`@earendil-works/pi-roam/v1/web/terminals`): the Terminals pane's token (a tool
// card's "Open window N" opens a terminal beside the conversation through it), and `useOpenTerminal`, a new terminal
// running a command shown there (New terminal, another plugin's key that opens an editor).

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { plugin, type Result, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef } from "react";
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
 * Opens a terminal as `opening` says and shows it in the Terminals pane once its command is typed: its id, the refusal
 * in the reader's words, or `busy` (nothing opened) while this opener's previous open is still out. A command handler
 * answers it as is, so a refusal shows as the command's failure notice.
 */
export type TerminalOpener = (opening?: TerminalOpening) => Promise<Result<TerminalId>>;

/**
 * Opens new terminals in session `session` where it works, each shown in the Terminals pane of the session area around
 * the caller, one at a time (call it once per command a plugin binds). `undefined` where New terminal isn't offered:
 * while the session's terminals, where it works or its machines load; where it works nowhere; for a person who may only
 * watch on its machine (`Terminals.open` checks the machine rule again); outside a session area, which has no pane.
 * The terminal opens at the default size in the page's light or dark; the page showing it sizes it. Call the opener
 * from a handler, never an effect: it is a new function at every render.
 */
export function useOpenTerminal(session: SessionId): TerminalOpener | undefined {
	const hold = useHeld(Terminals, { session }, NO_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const where = useSessionWhere(session);
	const machines = useMachines(session);
	const side = useSessionSide();
	// The caller's visit to this session's area: an open answered after it ended (the person moved to another session,
	// the caller unmounted) shows nothing, since the area's opener would move whatever the page shows now.
	const visit = useRef<object>(undefined);
	useLayoutEffect(() => {
		const now = {};
		visit.current = now;
		return () => {
			if (visit.current === now) visit.current = undefined;
		};
	}, [session, side]);
	const terminals = held?.plain;
	if (terminals === undefined || side === undefined || where.kind !== "somewhere") return undefined;
	const { location } = where;
	const usable =
		machines.kind === "ready" &&
		machines.rows.some((row) => row.machine === location.machine && row.access === "use");
	if (!usable) return undefined;
	return ({ command, cwd, name } = {}) =>
		action.run(async (ctx) => {
			const from = visit.current;
			const defaults = {
				at: startAt(location, cwd),
				size: DEFAULT_SIZE,
				scheme: schemeOf(document.documentElement),
			};
			// Only the opening's own fields go on the wire: a plugin's object may carry others, or one set to `undefined`.
			const { terminal } = await terminals.open(
				{ ...defaults, ...(command === undefined ? {} : { command }), ...(name === undefined ? {} : { name }) },
				ctx,
			);
			if (from !== undefined && visit.current === from) side.open(TerminalsPane, terminal);
			return terminal;
		});
}

/** A hold reading no member: the session's terminals for their `open`. */
const NO_READ = [] as const;
