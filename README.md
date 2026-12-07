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

## Prompts

### `review_figma_frame`

Argument: `figma_url` (required), a link to a Figma frame that includes its `node-id`.

Starts a design review. Claude reads the frame with the connected Figma MCP tools
and matches each element to a mapped intent. It then checks components with
`resolve_component` and values with `get_design_token`, and proposes changes,
listing missing mappings and design differences as decisions for the developer.
It makes no edits until you approve. After approval it applies the agreed changes,
runs the project's build, and checks the changed elements for accessibility
(role, name, Tab focus, focus indicator, contrast) with the project's own tests
or with Playwright and axe.

The prompt lists the intents and token names from the project's
`design-system.json` when it is requested, so it holds no company-specific values.
It needs a Figma MCP server connected in the same Claude Code session.

In Claude Code:

```
/mcp__design-system__review_figma_frame https://www.figma.com/design/<fileKey>/<name>?node-id=1-12
```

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
