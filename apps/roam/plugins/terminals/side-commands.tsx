// The Terminals pane's side entry's commands (target §21, "Commands and keys"; `sidePart`'s `commands`), mounted by a
// session view with a side area (`SessionCommands`) in its command scope, so they act on the view around the focus.
// Open terminal shows the Terminals pane in that view's area (where it was, else its newest running terminal). New
// terminal opens one where the session works, as the pane's New does, then shows it in the pane (`useOpenTerminal`,
// which offers it only where New is: a session working nowhere, or a person who may only watch, gets no New
// terminal). Both open the pane as a person's open: the address and the DOM's focus.

import { useCommand } from "@earendil-works/pi-roam/v1/web";
import type { SideCommandsProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { NewTerminal, OpenTerminal } from "./commands.ts";
import type { TerminalId } from "./contract.ts";
import { useOpenTerminal } from "./contract.web.ts";

/** The Terminals pane's side entry's commands (see the file's head). */
export function TerminalsCommands({ session, open }: SideCommandsProps<TerminalId | undefined>) {
	const openTerminal = useOpenTerminal(session);
	useCommand(OpenTerminal, () => open());
	useCommand(NewTerminal, openTerminal === undefined ? undefined : () => openTerminal());
	return null;
}
