# @mansi8140/design-system-mcp

An MCP server that tells coding agents what a project's design system really is:

- **Design tokens** from a URL or local files: W3C design-token JSON, or a Markdown
  design guide (DESIGN.md). Each value comes back with its source.
- **Components** of the UI library installed in the project, with the exact installed
  version and the import statement to use. They are read from the package's
  TypeScript declarations; the library's code is never run.
- **Design guidance** quoted from your own documentation pages, per component and
  platform, with the section heading and URL it came from.

There are two ways to start:

- **[Try the live demo](#try-the-live-demo)** to see how it answers, with nothing to install.
- **[Use your own design system](#use-your-own-design-system)** to connect your project's library and guidance.

## Try the live demo

The demo answers questions about web buttons from Fernhollow, a fictional design
system. There is nothing to install: open the
[demo page](https://design-system-mcp-indol.vercel.app/), or connect a client that
accepts a remote MCP URL to:

```
https://design-system-mcp-indol.vercel.app/mcp
```

For Claude Code, run this in any folder:

```sh
claude mcp add --transport http fernhollow-demo https://design-system-mcp-indol.vercel.app/mcp
```

Start `claude` in the same folder and run `/mcp` to check that `fernhollow-demo` is
connected. Then ask:

> Our account deletion flow has two steps. Should both Delete buttons use the warning style, and is red alone enough?

The answer should link to the [Fernhollow button guide](https://design-system-mcp-indol.vercel.app/guides/button).

### Try two projects

The demo also has two fictional projects that share guidance and tokens but use
different versions of one component library. Connect both, or copy the config for
another client from the [two projects page](https://design-system-mcp-indol.vercel.app/projects):

```sh
claude mcp add --transport http booking-design https://design-system-mcp-indol.vercel.app/projects/booking/mcp
claude mcp add --transport http check-in-design https://design-system-mcp-indol.vercel.app/projects/check-in/mcp
```

Then ask:

> Does our Button accept variant="link"? Give the package version and the declaration file you checked.

Booking's version accepts it and Check-in's does not.

## Use your own design system

The public demo only serves Fernhollow. To use your own design system, run the
published npm package,
[`@mansi8140/design-system-mcp@0.1.0`](https://www.npmjs.com/package/@mansi8140/design-system-mcp/v/0.1.0),
which reads your project: its configuration and the UI library installed in its
`node_modules`. You need Node.js 20 or later.

Put both files in your project's root folder, next to its `package.json`.

**1. `.mcp.json`** starts the server. Copy it as is; if you already have this file,
add the `design-system` entry to its `mcpServers`.

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@mansi8140/design-system-mcp@0.1.0"]
    }
  }
}
```

**2. `design-system.json`** says what to read. This example uses Microsoft's Fluent
library and its public button page:

```json
{
  "library": "@fluentui/react-components",
  "guidance": [
    {
      "component": "button",
      "platform": "web",
      "url": "https://fluent2.microsoft.design/components/web/react/core/button/usage"
    }
  ]
}
```

| Replace | With |
|---|---|
| `library` | The npm package name of your UI library. It must already be installed in this project. |
| `url` | Your team's button guidance page. It must be an HTTPS page that opens without signing in and has its text in the HTML, not added by JavaScript. |

Keep `button` and `web` for a web button page, or change them to match your page.

**3. Start `claude` from that same root folder**, approve the `design-system` server
when asked, and check the setup with:

> Which Button should I import, and what does our design guidance say about using it on the web? Cite the source.

The answer should give the import from your library, the version installed in your
project, and a link to your guidance page.

For other sources and flags, see [Options](#options).

## Add design tokens

Tokens can come from a local file or a URL. To try a local design guide, save this next
to your `package.json` as `design-guide.md`:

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

Then add `"tokens": { "files": ["design-guide.md"] }` to your `design-system.json`, and
ask Claude to look up the design token `colors.primary`; `get_design_token` returns:

```json
{
  "name": "colors.primary",
  "value": "#2b6cb0",
  "source": "design-guide.md",
  "type": "color",
  "description": "Primary: the color of primary buttons and links."
}
```

The values in this guide are fictional. For a URL, use `"tokens": { "url": "https://..." }`
instead. It must return the raw file, not a documentation page. The server reports your
tokens and your library separately; it does not apply the tokens to the library's theme.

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

Library and product names used here, such as Fluent, Primer and Storybook, only
show which packages and formats the server works with. They belong to their
owners, who are not affiliated with this project and do not endorse it.

## License

MIT. Dependencies are distributed under their own licenses.
