# design-system-mcp

An MCP server that tells coding agents which real component a project uses for a
design intent, and which version of it is installed.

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

## Using it with your own design system

The mapping belongs to the project, not the server. Put a `design-system.json`
at the root of your app (schema: `server/design-system.schema.json`):

```json
{
  "components": {
    "primary-action": { "package": "@acme/ui", "export": "Button" },
    "date-input":     { "package": "@acme/ui", "export": "DatePicker" },
    "chart":          { "package": "acme-charts", "export": "Chart", "default": true }
  }
}
```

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
