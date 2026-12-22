// Where a new terminal starts from a folder given as text: the agents' `open` tool's `cwd`, a plugin's
// `useOpenTerminal`'s on the page. Both read it in the same folder rules, so one text opens at one place.

import { invalid, resolvedPath } from "@earendil-works/pi-roam/v1";
import type { Location, LocationInput } from "@earendil-works/pi-roam/v1/harness";

/**
 * Where a new terminal starts: `location`, in `cwd` (relative to its folder, or full; by the rules of the system the
 * result is spelled for, `full-paths.ts`), its `.` and `..` resolved; refused for a path from a home folder (`~`),
 * which only the machine knows. The server places the result on the machine at the open.
 */
export function startAt(location: Location, cwd: string | undefined): LocationInput {
	if (cwd === undefined) return location;
	if (cwd.startsWith("~"))
		throw invalid("args", "terminals: `cwd` from a home folder (~) is not known here: give it relative or full");
	// A full path made from the location's folder (always a full path) and the caller's text.
	return { machine: location.machine, folder: resolvedPath(location.folder, cwd)! };
}
