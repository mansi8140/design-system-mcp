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

### `list_design_tokens`

Input: `{}`, or `{ "prefix": "color" }` to list one group.

Output (also returned as `structuredContent`):

```json
{
  "sources": ["src/tokens.json"],
  "count": 1,
  "tokens": [{ "name": "color.primary", "type": "color" }]
}
```

Use it to discover token names, then read a value with `get_design_token`.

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

The value is read from the token source on every call. `source` is the file the
token is defined in, relative to the project root, or the token URL when the
source is a URL. An unknown name returns a tool error that lists the known tokens.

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

## Onboarding a company's token source

A company needs no React app and no component mapping to use the token tools.
It only says where its tokens live, in a `design-system.json`:

```json
{
  "name": "Acme",
  "tokens": { "url": "https://design.acme.com/tokens/tokens.json" }
}
```

Or, for tokens kept in the repo, `"tokens": { "files": ["tokens/color.json"] }` (paths
relative to the config file). Use one of `files` or `url`, not both.

Then register the server with Claude Code in the company repo's `.mcp.json`:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/path/to/design-system-mcp/server/dist/index.js",
        "--config",
        "design-system.json"
      ]
    }
  }
}
```

The URL must:

- be `https://` (a redirect to plain HTTP is refused);
- return the raw file itself, for example from GitHub raw, S3 or a CDN: either
  W3C token JSON (below), or a Markdown design guide (below). A guide is recognized
  by a `.md`/`.markdown` path or a `text/markdown` Content-Type, so a raw `.md`
  link served as `text/plain` works. JSON may be served as `application/json` or `text/plain`;
- be readable without credentials. Authenticated sources aren't supported yet.

It is fetched on every call, with a 10-second timeout, so an update to the
published file shows up on the next call.

If the URL returns something else, both token tools return a tool error
instead of an empty list:

- an HTML page (a docs site, a GitHub `blob/` page, a login page):
  `… returned an HTML page (Content-Type: text/html), not design-token JSON or a Markdown design guide. It looks like a documentation or login page. Set tokens.url to the address of the raw file.`
- another format, such as YAML: `… returned Content-Type application/yaml, which is not a supported token format.`
- a `.md` file without token front matter: `… is not in a supported design-guide format: …`
- JSON with no `$value` tokens, such as the older Style Dictionary `value` format:
  `… is not in a supported token format: it defines no tokens.`
- an HTTP error, for example `HTTP 404`.

## Using it with your own design system

The mapping belongs to the project, not the server. To use `resolve_component`
as well, put a `design-system.json` at the root of your app (schema: `server/design-system.schema.json`):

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

`components` and `tokens` are both optional. Token files (and token URLs) use the [W3C design-token format](https://tr.designtokens.org/format/):
a node with `$value` is a token, and its name is its dotted path. Paths are relative
to the config file. For example, this defines `color.primary`:

```json
{ "color": { "$type": "color", "primary": { "$value": "#0a66ff" } } }
```

A token file can also be a Markdown design guide (`.md`) in the DESIGN.md layout:
its YAML front matter defines token groups, and each group's keys are token
names, for example:

```yaml
---
colors:
  primary: "#0078d2"
rounded:
  sm: "4px"
---
```

The tokens get the guide's own reference names (`colors.primary`, as the guide
writes `{colors.primary}`). The `colors`, `typography`, `rounded` and `spacing`
groups are read, typed `color`, `typography`, `dimension` and `dimension`. Other
front-matter keys, such as `components` and `seo`, are ignored. A bullet in the prose
such as ``- **AA Blue** (`{colors.primary}` — #0078d2): …`` becomes that token's
description; the value always comes from the front matter. A `.md` file with no
front matter, or none of those groups, is an error. A guide can also be given as
`tokens.url`, for example a raw GitHub link to the `.md` file:

```json
{ "tokens": { "url": "https://raw.githubusercontent.com/<org>/<repo>/main/american-airlines.design.md" } }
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
