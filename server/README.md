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

- **[Use your own design system](#use-your-own-design-system)** with one file in your project.
- **[Try the live demo](#try-the-live-demo)** to see how it answers, with nothing to install.

## Use your own design system

Run the npm package,
[`@mansi8140/design-system-mcp`](https://www.npmjs.com/package/@mansi8140/design-system-mcp).
It runs on your computer, reads your design system's public documentation, and looks up the
components installed in your project. You need **Node.js 22.12 or later**.

### One file

> **Requires 0.3.0 or later.**

Save this as `.mcp.json` in your project's root folder, next to its `package.json`. If you already
have that file, add the `design-system` entry to its `mcpServers`. The example reads Microsoft's
Fluent documentation; change `DESIGN_DOCS_URL` to your own design system's homepage.

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@mansi8140/design-system-mcp@0.3.0"],
      "env": {
        "DESIGN_DOCS_URL": "https://fluent2.microsoft.design/"
      }
    }
  }
}
```

Start `claude` in that folder and choose to use the `design-system` server when asked; the option
already selected may be to continue without it. Then ask an ordinary question:

> Our settings screen lets someone delete their account in two steps. How should we present the first action and the final confirmation? Cite the guidance you used.

- **What is read:** pages on that site, found through its links and sitemap, up to 25 for one question.
  If the address has a path, such as `https://example.com/design/`, only pages under that path are read.
- **Pages built with JavaScript** are opened in a hidden browser: your installed Google Chrome or
  Microsoft Edge, with nothing to set up. Without either, run this once (about 210 MB):
  `npx -y playwright-core@1.66.1 install chromium-headless-shell`
- **Time:** the first question about a large site can take 10 to 40 seconds. Follow-up questions
  reuse the pages already read.
- **Pages behind a login** are not supported yet; the answer says so.

Limits and details are in the [reference](https://github.com/mansi8140/design-system-mcp/blob/main/docs/reference.md#searching-a-whole-design-system).

#### Components your code imports

The same file is enough to ask about a component your code already uses. With this in
`src/SettingsFooter.tsx`:

```tsx
import { Button as SaveButton } from '@fluentui/react-components';
```

ask "Does the SaveButton in `src/SettingsFooter.tsx` accept `appearance='danger'`?" The server follows the import
to the package installed for that file, and answers for that exact version.
[What is read and what isn't](https://github.com/mansi8140/design-system-mcp/blob/main/docs/reference.md#components-from-your-code).

Add `"DESIGN_COMPONENT_LIBRARY": "@company/ui"` to `env` to name the library to prefer when there is no import to
follow: for new code, or to list what the library offers. Without it, Claude asks which one to use if several of your
libraries have the component. An import in your code always wins over it.

### One exact page

> **Requires 0.2.0 or later.**

Use this instead of `DESIGN_DOCS_URL` when one page should be the only source of guidance:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@mansi8140/design-system-mcp@0.3.0"],
      "env": {
        "DESIGN_GUIDANCE_PAGE_URL": "https://fluent2.microsoft.design/components/web/react/core/button/usage",
        "DESIGN_COMPONENT_LIBRARY": "@fluentui/react-components"
      }
    }
  }
}
```

| Value | What to put there |
|---|---|
| `DESIGN_GUIDANCE_PAGE_URL` | The address of one page in your design documentation, such as your Button page. Only that page is read, not the rest of the site. It must be an HTTPS page that opens without signing in and has its text in the HTML, not added by JavaScript. |
| `DESIGN_COMPONENT_LIBRARY` | The npm package name of your UI library. Install it in this project yourself; the server reports the version it finds there. |
| `DESIGN_TOKENS_URL` | Not in the example; add it here or to the first setup if you have one. The HTTPS address of your token file itself (W3C design-token JSON or a DESIGN.md guide), not a page about tokens. |

Each value is optional: leave out a line you don't need. If `DESIGN_DOCS_URL` is also set, the exact page is used and
`DESIGN_DOCS_URL` is not. Then ask:

> When should a button be primary, and which props does our Button accept? Cite the sources.

The page counts as evidence only for what its title and headings cover. Ask a Button page
about date pickers, or a page that never mentions iOS about iOS, and the answer should be
that your guidance doesn't say. For the exact rules, see the [reference](https://github.com/mansi8140/design-system-mcp/blob/main/docs/reference.md#environment-variables).

### Two files

> **Requires 0.1.0 or later.**

Use a catalog of pages when you want to choose the page for each component and platform, or need other
settings such as local token files, Storybook links or named intents.

Put both files in your project's root folder, next to its `package.json`.

**1. `.mcp.json`** starts the server. Copy it as is; if you already have this file,
add the `design-system` entry to its `mcpServers`.

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@mansi8140/design-system-mcp@0.3.0"]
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

## Try the live demo

The demo answers questions about web buttons from Fernhollow, a fictional design
system, and only from that. There is nothing to install: open the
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

The server also reads `DESIGN_DOCS_URL` (0.3.0 or later), and `DESIGN_GUIDANCE_PAGE_URL`, `DESIGN_TOKENS_URL` and
`DESIGN_COMPONENT_LIBRARY` (0.2.0 or later) from its environment. For the same
source, a flag wins over a variable, and a variable over the config file. One guidance source is used at a time:
`--guidance-url` (a list of pages), else `DESIGN_GUIDANCE_PAGE_URL` (one page), else `DESIGN_DOCS_URL` (a whole
design system), else `guidance` in the config file.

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
| `resolve_component` | One component by design intent (`primary-action`) or name (`ActionIcon`). Given the `file` that uses it, follows its import to the installed package. |
| `get_component_props` | The props an installed component accepts, read from its TypeScript declarations: type, whether required, literal choices, documented default and declaring file. Optional `props` list. Props it cannot read are reported as unverified, not invalid. |
| `get_design_guidance` | Excerpts from the documentation pages configured for one component on one platform, with headings and source URL. Optional `query`. With `DESIGN_DOCS_URL` or `DESIGN_GUIDANCE_PAGE_URL`, it takes just the question as `query`. |
| `review_figma_frame` (prompt) | Reviews a Figma frame against the project's components and tokens, using a connected Figma MCP server. |

A component whose package is not installed is still listed, with `"installed": false`
and `"version": null`.

Each `guidance` page must be an HTTPS page, readable without signing in, whose text
is in its HTML; JavaScript is not run and links are not followed (only `DESIGN_DOCS_URL` does either). An unconfigured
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
