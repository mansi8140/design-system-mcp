# design-system-mcp

An MCP server that tells coding agents which real component a project uses for a
design intent, which version of it is installed, and what the project's design
tokens are.

- `server/` — the reusable server (TypeScript, stdio).
- `examples/react/` — a React + Mantine app with its own mapping.

## Tools

### `resolve_component`

Input: `{ "intent": "primary-action" }`, or a component name from the configured
library such as `{ "intent": "ActionIcon" }` (looked up as `action-icon`).

Output (also returned as `structuredContent`):

```json
{
  "intent": "primary-action",
  "component": "Button",
  "package": "@mantine/core",
  "installed": true,
  "version": "9.9.0",
  "import": "import { Button } from '@mantine/core';",
  "source": "design-system.json"
}
```

`version` is read from the package's `package.json` in the project's
`node_modules`. It is the exact version installed, not the range in `package.json`.
`source` is where the mapping came from: the config file, the catalog URL, or the library
(see [Onboarding a company's component library](#onboarding-a-companys-component-library)).
If the package is not installed, the tool returns an error saying its installed
version is unknown.

### `list_components`

Input: `{}`, or `{ "query": "button" }` to list only intents or component names containing that text.

Output (also returned as `structuredContent`):

```json
{
  "count": 2,
  "components": [
    {
      "intent": "action-icon",
      "component": "ActionIcon",
      "package": "@mantine/core",
      "installed": true,
      "version": "9.9.0",
      "import": "import { ActionIcon } from '@mantine/core';",
      "source": "library @mantine/core"
    },
    {
      "intent": "primary-action",
      "component": "Button",
      "package": "@mantine/core",
      "installed": true,
      "version": "9.9.0",
      "import": "import { Button } from '@mantine/core';",
      "source": "design-system.json",
      "description": "The main call to action on a screen."
    }
  ]
}
```

Lists the components the project can use, sorted by intent, from the same loader
as `resolve_component`: components discovered from the configured `library`,
plus intents mapped by a `catalog.url` and inline `components`. A discovered
component's intent is its name in kebab-case. `source` says where each one came
from, and `docs` links to its Storybook page when a Storybook is configured.

A component whose package is not installed in the project stays in the list,
with its version reported as unknown:

```json
{
  "intent": "data-chart",
  "component": "Chart",
  "package": "@acme/charts",
  "import": "import Chart from '@acme/charts';",
  "source": "https://design.acme.com/components.json",
  "installed": false,
  "version": null,
  "note": "Installed version unknown: @acme/charts is not installed in /path/to/app. Run npm install @acme/charts there before using this component."
}
```

`message` is set when part of the list could not be read (for example a library
that is not installed). If nothing is mapped (for example a company that
configures only a design-guide `tokens.url`), `components` is empty and
`message` explains how to connect a component library.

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

## Onboarding a company's component library

The smallest config a project needs is the npm package of its component
library, in its `design-system.json`:

```json
{ "library": "@acme/ui" }
```

With the package installed in the project, `list_components` lists every
component it exports, with the import statement and the exact installed version.
The components are read from the package's TypeScript declarations (`.d.ts`) in
`node_modules`; the library's code is never run. Exports that are not components
(hooks, functions, constants, enums, React contexts and types) are left out.
Libraries without type declarations need a catalog or inline mapping instead.
For several libraries, give a list: `"library": ["@acme/ui", "@acme/charts"]`.

### Adding the library's Storybook

If the library publishes a Storybook, add its link to get a docs page for each
component:

```json
{
  "library": {
    "package": "@primer/react",
    "storybook": "https://primer.style/react/storybook"
  }
}
```

Any Storybook link works: its home page, a link to one story or docs page
(`?path=/docs/...`), or its `index.json`. The server reads `index.json`
(Storybook 7 and later) or `stories.json` (Storybook 6.4 and 6.5), over HTTPS,
and reuses it for 5 minutes. The installed package still decides what is
listed and imported; Storybook adds `docs` links by component name. If the
package is not installed, the Storybook's components are listed instead, each
with `"installed": false` and `"version": null`, so a team can see what a library
offers before installing it. A Storybook does not say which npm package its
components come from, which is why `package` is required.

### Naming design intents: catalogs and inline mappings

Discovered components are keyed by name (`button`, `action-icon`). To name
design intents such as `primary-action`, map them inline, or publish a catalog
once and share it across projects:

```json
{
  "library": "@acme/ui",
  "catalog": { "url": "https://design.acme.com/components.json" },
  "components": {
    "page-title": { "package": "@acme/ui", "export": "Heading" }
  }
}
```

The catalog URL must return JSON with a `components` map in the same format as
`design-system.json` (other keys are ignored, so a company can host its own
`design-system.json` as the catalog):

```json
{
  "components": {
    "primary-action": { "package": "@acme/ui", "export": "Button" },
    "data-chart":     { "package": "@acme/charts", "export": "Chart", "default": true }
  }
}
```

The URL must be HTTPS (redirects included) and return the raw JSON file, not a
documentation or login page; JSON served as `text/plain`, as raw file hosts do,
is accepted. It is fetched on every call, so catalog changes apply without a
restart. Versions always come from the project's own `node_modules`.

When the same intent is defined more than once, inline `components` win over
the catalog, which wins over discovered library components. Each result's
`source` says which one was used.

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

`library`, `components`, `catalog` and `tokens` are all optional. Token files (and token URLs) use the [W3C design-token format](https://tr.designtokens.org/format/):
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
  primary: "#2b6cb0"
rounded:
  sm: "4px"
---
```

The tokens get the guide's own reference names (`colors.primary`, as the guide
writes `{colors.primary}`). The `colors`, `typography`, `rounded` and `spacing`
groups are read, typed `color`, `typography`, `dimension` and `dimension`. Other
front-matter keys, such as `components` and `seo`, are ignored. A bullet in the prose
such as ``- **Primary** (`{colors.primary}` — #2b6cb0): …`` becomes that token's
description; the value always comes from the front matter. A `.md` file with no
front matter, or none of those groups, is an error. A guide can also be given as
`tokens.url`, for example a raw GitHub link to the `.md` file:

```json
{ "tokens": { "url": "https://raw.githubusercontent.com/<org>/<repo>/main/design-guide.md" } }
```

[`examples/react/example.design.md`](examples/react/example.design.md) is a
complete, fictional guide in this layout that you can copy as a starting point.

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

### Try it locally

The repo's `.mcp.json` runs the built server against [`examples/react`](examples/react),
whose [`design-system.json`](examples/react/design-system.json) reads tokens from
`src/tokens.json` and from [`example.design.md`](examples/react/example.design.md)
(a small, fictional design guide), and discovers components from the installed
`@mantine/core`:

```json
{
  "library": "@mantine/core",
  "components": { "primary-action": { "package": "@mantine/core", "export": "Button" } },
  "tokens": { "files": ["src/tokens.json", "example.design.md"] }
}
```

After [Setup](#setup), start `claude` from the repo root and ask, for example,
"What is `colors.primary`, and which Button should I import?". Claude calls
`get_design_token`, which returns `#2b6cb0` with `source: "example.design.md"`,
and `resolve_component`, which returns `import { Button } from '@mantine/core';`
with the version installed in `examples/react/node_modules`.

## Using it in your own project from `.mcp.json`

A team can configure the server entirely from Claude Code's `.mcp.json`, with no
`design-system.json`: give it your token URL, your UI package, or both.

Once the package is published as `@mansi8140/design-system-mcp`, add this to the
`.mcp.json` at the root of **your** project, replacing the two placeholders:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@mansi8140/design-system-mcp@0.1.0",
        "--tokens-url", "<YOUR_TOKEN_URL>",
        "--library", "<YOUR_UI_PACKAGE>"
      ]
    }
  }
}
```

Until then, build the server once (see [Setup](#setup)) and use
`"command": "node"` with `"/absolute/path/to/design-system-mcp/server/dist/index.js"`
as the first argument instead of `-y` and the package name.

| Placeholder | Replace with | Example |
|---|---|---|
| `<YOUR_TOKEN_URL>` | An HTTPS URL that returns your design tokens: W3C design-token JSON, or a Markdown design guide (DESIGN.md) such as a raw link to a file like [`example.design.md`](examples/react/example.design.md). It must return the raw file, not a documentation page. | `https://raw.githubusercontent.com/<org>/<repo>/main/design-guide.md` |
| `<YOUR_UI_PACKAGE>` | The npm package of the UI library **installed in your project** (`npm install` it first). | `@mantine/core` |

Use either flag alone, or both; leave out the one you don't need. Start `claude`
from your project's root: the server looks for your UI package in that folder's
`node_modules` (pass `--project <dir>` to use another folder).

- Tokens are read from the URL on every call; `get_design_token` returns each
  value with the URL as its `source`.
- Components and their exact installed versions come from your project's
  `node_modules`; the library's code is never run.

The token source and the UI library are separate inputs. The server reports
both side by side but does not apply your tokens to the library's theme; your
app does that (for example through the library's theme provider).

### Flags and a config file together

The flags work with or without a config file. When `design-system.json` (or the
file named by `--config`) also exists, each flag replaces only its own setting:

| Flag | Replaces | Kept from the file |
|---|---|---|
| `--tokens-url <https-url>` | `tokens` | everything else |
| `--library <npm-package>` | `library` | everything else, including `components` and `catalog` |

A Storybook link, a component catalog and named intents still go in the config
file (see [Onboarding a company's component library](#onboarding-a-companys-component-library)).
An invalid flag (a non-HTTPS URL, or something that is not an npm package name)
stops the server at startup with a message naming the flag; run
`node server/dist/index.js --help` for the full usage.

## Trademarks and third-party software

Library and product names in this README, such as Mantine, Primer, Carbon and
Storybook, are used only to show which packages and formats the server works
with. They belong to their owners, who are not affiliated with this project and
do not endorse it. The example design guide and its values are fictional.

This project's own code is released under the [MIT License](LICENSE). Its npm
dependencies are distributed under their own licenses, which are included in
their packages when installed.
