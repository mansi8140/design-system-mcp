# @mansi8140/design-system-mcp

An MCP server that tells coding agents what a project's design system really is:

- **Design tokens** from a URL or local files: W3C design-token JSON, or a Markdown
  design guide (DESIGN.md). Each value comes back with its source.
- **Components** of the UI library installed in the project, with the exact installed
  version and the import statement to use. They are read from the package's
  TypeScript declarations; the library's code is never run.
- **Design guidance** quoted from your own documentation pages, per component and
  platform, with the section heading and URL it came from.

Requires Node.js 20 or later.

## Use it in Claude Code

**Available after publication:** the `npx` command below works once
`@mansi8140/design-system-mcp` is published to npm. It has not been published yet.

Add this to the `.mcp.json` at the root of your project, replace the two
placeholders, and start `claude` from that folder:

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

| Placeholder | Replace with | Example |
|---|---|---|
| `<YOUR_TOKEN_URL>` | An HTTPS URL that returns your design tokens as W3C design-token JSON or a Markdown design guide (DESIGN.md). It must return the raw file, not a documentation page. | `https://raw.githubusercontent.com/<org>/<repo>/main/design-guide.md` |
| `<YOUR_UI_PACKAGE>` | The npm package of the UI library **installed in your project** (`npm install` it first). Versions come from your `node_modules`. | `@mantine/core` |

Use either flag alone, or both. The token source and the UI library are separate
inputs: the server reports both, but does not apply your tokens to the library's
theme.

## Try it with a local design guide

To try the server before publishing a token URL, save a guide next to your
`package.json` as `design-guide.md`:

```markdown
---
name: "Example Design System"
colors:
  primary: "#2b6cb0"
  accent: "#c05621"
rounded:
  sm: "4px"
spacing:
  md: "16px"
---

- **Primary** (`{colors.primary}` — #2b6cb0): the color of primary buttons and links.
```

Then add a `design-system.json` beside it that names the guide and your installed
UI package:

```json
{
  "tokens": { "files": ["design-guide.md"] },
  "library": "@mantine/core"
}
```

and use the `.mcp.json` entry above without the two flags (`"args": ["-y",
"@mansi8140/design-system-mcp@0.1.0"]`, available after publication). Ask Claude to look up the design token
`colors.primary`; `get_design_token` returns:

```json
{
  "name": "colors.primary",
  "value": "#2b6cb0",
  "source": "design-guide.md",
  "type": "color",
  "description": "Primary: the color of primary buttons and links."
}
```

and `resolve_component` for `Button` returns `import { Button } from '@mantine/core';`
with the version installed in your `node_modules`. The values in this guide are
fictional.

## Options

```
design-system-mcp [--project <dir>] [--config <file>] [--tokens-url <https-url>] [--library <npm-package>]
                  [--guidance-url <https-url>]
```

| Option | Meaning |
|---|---|
| `--project <dir>` | Project whose `node_modules` and config are used. Defaults to `$DESIGN_SYSTEM_PROJECT`, then the current directory. |
| `--config <file>` | Config file. Defaults to `<project>/design-system.json`. Optional when a flag below is given. |
| `--tokens-url <https-url>` | Token source. Replaces `tokens` from the config file. |
| `--library <npm-package>` | UI library installed in the project. Replaces `library` from the config file. |
| `--guidance-url <https-url>` | Shared list of guidance pages: JSON with a `guidance` list, as in `design-system.json`. Replaces `guidance` from the config file. |

A `design-system.json` adds what flags can't express: local token files, guidance pages, a
Storybook link for docs pages, a shared component catalog URL, and named design
intents such as `primary-action`. Its JSON schema ships in this package as
`design-system.schema.json`. When both exist, each flag replaces only its own
setting.

```json
{
  "$schema": "./node_modules/@mansi8140/design-system-mcp/design-system.schema.json",
  "library": { "package": "@primer/react", "storybook": "https://primer.style/react/storybook" },
  "components": { "primary-action": { "package": "@primer/react", "export": "Button" } },
  "tokens": { "files": ["tokens/color.json"] },
  "guidance": [{ "component": "button", "platform": "web", "url": "https://design.acme.com/web/button" }]
}
```

## Tools and prompts

| Name | What it does |
|---|---|
| `get_design_token` | One token by dotted name (`colors.primary`): its value, type, description and source. |
| `list_design_tokens` | Token names and types, optionally under a prefix such as `colors`. |
| `list_components` | Every component the project can use, with intent, import, installed version and source. Optional `query` filter. |
| `resolve_component` | One component by design intent (`primary-action`) or name (`ActionIcon`). |
| `get_component_props` | The props an installed component accepts, read from its TypeScript declarations: type, whether required, literal choices, documented default and declaring file. Optional `props` list. Props it cannot read are reported as unverified, not invalid. |
| `get_design_guidance` | Excerpts from the documentation pages configured for one component on one platform, with headings and source URL. Optional `query`. |
| `review_figma_frame` (prompt) | Reviews a Figma frame against the project's components and tokens, using a connected Figma MCP server. |

A component whose package is not installed is still listed, with `"installed": false`
and `"version": null`.

Each `guidance` page must be an HTTPS page, readable without signing in, whose text
is in its HTML; JavaScript is not run and links are not followed. An unconfigured
platform is an error listing the available ones, never another platform's guidance.

URLs are fetched exactly as configured, but whenever the server returns a URL (a
source, a citation, an error or the review prompt), any password and every query
value are replaced by `REDACTED`, and the `#fragment` is left out.

## How it works

- Claude Code starts the server and sends it tool calls over stdio. On every
  call, the server reads `design-system.json` and the flags, the token files or
  token URL, and the project's `node_modules`, so edits apply without a restart.
- Tokens keep their source: the file, relative to the project, or the URL.
- Components come from three places, lowest priority first: the `library`
  (exports whose TypeScript type is a React component), a `catalog.url`, and
  inline `components`. Versions are read from the installed package's own
  `package.json`.
- The server only reads. It never edits files, never runs the UI library's code,
  and never contacts Figma.

### The Figma review

Connect a Figma MCP server to Claude Code yourself, then run:

```
/mcp__design-system__review_figma_frame https://www.figma.com/design/<fileKey>/<name>?node-id=1-12
```

This server returns review instructions filled in with the project's intents and
token names. Claude then reads the frame through the Figma connection, checks
components and tokens with this server's tools, and shows a proposal. It edits
nothing until you approve; after that it applies the changes, runs the build and
checks accessibility. Those steps are instructions to the agent; the server
itself only answers tool calls.

## Trademarks

Library and product names used here, such as Mantine, Primer and Storybook, only
show which packages and formats the server works with. They belong to their
owners, who are not affiliated with this project and do not endorse it.

## License

MIT. Dependencies are distributed under their own licenses.
