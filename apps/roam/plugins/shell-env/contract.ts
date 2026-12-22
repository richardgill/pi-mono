// The shell environment plugin's contract for every host (`@earendil-works/pi-roam/v1/shell-env`): pi's grammar of a
// configured value (`"!command"`, or a template reading `$NAME`), as models.json and this Pi's mcp.json write keys,
// header values and client secrets. Pure: a page checks a value's shape with it; server code reads the variables and
// runs the command (`runConfigCommand`, `@earendil-works/pi-roam/v1/server/shell-env`).

export {
	type ConfigValueRef,
	isReference,
	parseConfigValue,
	type Resolved,
	resolveTemplate,
	type TemplatePart,
	variablesOf,
} from "./config-value.ts";
