# design-system-mcp

An MCP server that tells coding agents which real component a project uses for a
design intent, which version of it is installed, and what the project's design
tokens are.

- `server/` — the reusable server (TypeScript, stdio).
- `examples/react/` — a React + Mantine app with its own mapping.

## Tools

### `resolve_component`

Input: `{ "intent": "primary-action" }`

Output (also returned as `structuredContent`):

```json
{
  "intent": "primary-action",
  "component": "Button",
  "package": "@mantine/core",
  "version": "9.9.0",
  "import": "import { Button } from '@mantine/core';"
}
```

`version` is read from the package's `package.json` in the project's
`node_modules`. It is the exact version installed, not the range in `package.json`.

### `get_design_token`

Input: `{ "name": "color.primary" }`

Output (also returned as `structuredContent`):

```json
{
  "name": "color.primary",
  "value": "#1971c2",
  "source": "src/tokens.json",
  "type": "color",
  "description": "Brand primary. Matches Mantine's blue[8] (primaryShade 8, 5.02:1 with white text)."
}
```

The value is read from the project's token file on every call, and `source` is
that file, relative to the project root. An unknown name returns a tool error
that lists the known tokens.

## Using it with your own design system

The mapping belongs to the project, not the server. Put a `design-system.json`
at the root of your app (schema: `server/design-system.schema.json`):

```json
{
  "components": {
    "primary-action": { "package": "@acme/ui", "export": "Button" },
    "date-input":     { "package": "@acme/ui", "export": "DatePicker" },
    "chart":          { "package": "acme-charts", "export": "Chart", "default": true }
  },
  "tokens": {
    "files": ["tokens/color.json", "tokens/spacing.json"]
  }
}
```

`tokens` is optional. Token files use the [W3C design-token format](https://tr.designtokens.org/format/):
a node with `$value` is a token, and its name is its dotted path. Paths are relative
to the config file. For example, this defines `color.primary`:

```json
{ "color": { "$type": "color", "primary": { "$value": "#0a66ff" } } }
```

A name defined in two files is an error. Aliases (`"{color.blue.6}"`) and composite
values (shadows, typography) are not resolved yet.

Then point the server at your app:

```sh
node server/dist/index.js --project path/to/your-app [--config path/to/mapping.json]
```

The mapping is read again on every call, so you don't need to restart the server after editing it.

## Setup

```sh
(cd examples/react && npm install)
(cd server && npm install && npm run build)
(cd server && npm test)   # end-to-end test over stdio against examples/react
```

The server is registered for Claude Code in `.mcp.json` (project scope). The first time you
run `claude` in this repo, approve the `design-system` server when Claude asks. Paths in
`.mcp.json` are relative, so start `claude` from the repo root.
