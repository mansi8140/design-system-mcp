# design-system-mcp

An [MCP](https://modelcontextprotocol.io) server that tells a coding agent (such
as Claude Code) what a project's design system really is, so the code it writes
uses the project's real tokens and components instead of guesses:

- **Design tokens** from local files or an HTTPS URL, in W3C design-token JSON or
  a Markdown design guide (DESIGN.md). Each value comes back with the file or
  URL it came from.
- **Components** from the UI library installed in the project, with the exact
  installed version and the import statement to use, plus any design intents you
  name yourself (for example `primary-action` → `Button`).
- **Design guidance** quoted from your own documentation pages, per component and
  platform, with the section heading and URL it came from.
- **A Figma review prompt** that has the agent compare a Figma frame with those
  tokens and components, and propose changes before editing anything.

The server only reads: config, token files and URLs, guidance pages, and the project's
`node_modules`. It never edits files or runs the UI library's code.

> **Not on npm yet.** The intended way to install the server is the npm package
> `@mansi8140/design-system-mcp`, started with `npx`. That package has not been
> published, so `npx @mansi8140/design-system-mcp` does not work yet. Until it
> is, build the server from a clone of this repository, as the quick start below
> does.

## What you need

- **Node.js 20.19+ or 22.12+** and npm. The server alone needs Node 20; the
  example app's Vite build needs the newer versions.
- **Git**, and read access to this repository.
- **Claude Code** to follow the quick start. Any MCP client that can launch a
  stdio server works the same way.

## Quick start

Clone the repo, build the server, and install the example app's dependencies:

```sh
git clone https://github.com/mansi8140/design-system-mcp.git
cd design-system-mcp
(cd server && npm ci && npm run build)
(cd examples/react && npm ci)
```

The repo's [`.mcp.json`](.mcp.json) already registers the server for Claude Code,
pointed at the example app in [`examples/react`](examples/react). Start Claude
Code from the repo root, and approve the `design-system` server when asked:

```sh
claude
```

### First tool call

Ask:

> Use the design-system server to look up the design token `colors.primary`.

Claude calls `get_design_token` with `{ "name": "colors.primary" }` and gets:

```json
{
  "name": "colors.primary",
  "value": "#2b6cb0",
  "source": "example.design.md",
  "type": "color",
  "description": "Primary: the color of primary buttons, links and focus outlines."
}
```

The value comes from [`examples/react/example.design.md`](examples/react/example.design.md),
a small, fictional design guide that the example's
[`design-system.json`](examples/react/design-system.json) lists as a token file.

Then try a component:

> Which Button should I import?

`resolve_component` with `{ "intent": "Button" }` returns
`import { Button } from '@mantine/core';`, with `"version"` set to the
`@mantine/core` version installed in `examples/react/node_modules` (9.9.0 at the
time of writing) and `"source": "library @mantine/core"`.

Run `/mcp` in Claude Code to see the server's status and tools. To check
everything without Claude, run the end-to-end tests: `(cd server && npm test)`.

## Use it in your own project

**With npm (intended; not published yet).** Once `@mansi8140/design-system-mcp`
is on npm, add this to the `.mcp.json` at the root of **your** project and replace
the two placeholders:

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

**From a clone (works today).** Until the package is published, use the server
you built in the quick start instead, replacing the path with where you cloned
this repo:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/to/design-system-mcp/server/dist/index.js",
        "--tokens-url", "<YOUR_TOKEN_URL>",
        "--library", "<YOUR_UI_PACKAGE>"
      ]
    }
  }
}
```

| Placeholder | Replace with | Example |
|---|---|---|
| `<YOUR_TOKEN_URL>` | An HTTPS URL that returns your design tokens as W3C design-token JSON or a Markdown design guide. It must return the raw file, not a documentation page. | `https://raw.githubusercontent.com/<org>/<repo>/main/design-guide.md` |
| `<YOUR_UI_PACKAGE>` | The npm package of the UI library **installed in your project** (`npm install` it first). | `@mantine/core` |

Use either flag alone, or both. Start `claude` from your project's root: the
server looks for your UI package in that folder's `node_modules` (add
`"--project", "<dir>"` to use another folder). The token source and the UI library
are separate inputs: the server reports both, but does not apply your tokens to
the library's theme; your app does that.

For local token files, guidance pages, a Storybook link, a shared component
catalog, or your own intent names, add a `design-system.json` to your project; see the
[configuration reference](docs/reference.md#configuration).

## Documentation

| Document | Read it to |
|---|---|
| [How the server works](docs/architecture.md) | Follow a token and a component lookup through the code, and see who does what in a Figma review |
| [Reference](docs/reference.md) | Look up every tool's input and output, the review prompt, flags, `design-system.json`, token formats and component sources |
| [Example: reviewing an account deletion flow with GOV.UK guidance](docs/examples/govuk-account-deletion.md) | See how guidance from `get_design_guidance` led to one approved button change, and what a follow-up review confirmed |
| [`server/README.md`](server/README.md) | Read the npm package's page: it is shown on npm once the package is published, and describes the `npx` setup |

## Repository layout

| Path | What it is |
|---|---|
| [`server/`](server) | The MCP server (TypeScript, stdio). Sources in [`server/src`](server/src) (start with its [reading order](server/src/README.md)), end-to-end tests in [`server/test`](server/test). |
| [`examples/react/`](examples/react) | A React + Mantine app with a [`design-system.json`](examples/react/design-system.json), a token file and an example design guide. |
| [`examples/fluent/`](examples/fluent) | Configuration only: button guidance for web and iOS from the Fluent 2 documentation. |
| [`docs/`](docs) | How the server works, and the full reference. |
| [`.mcp.json`](.mcp.json) | Registers the server with Claude Code for this repo, against `examples/react`. |

## Development

```sh
(cd server && npm test)                            # build, then run the end-to-end tests over MCP
(cd server && npm pack --pack-destination /tmp)    # build the npm package, to inspect it
```

The tests start the built server over stdio, as an MCP client would, and serve
token, catalog, Storybook and guidance URLs from a local HTTPS server, so they need no
network access. They need `openssl` on your `PATH` to create that server's
temporary certificate.

### Hosted demo

A small web service lets people try `get_design_guidance` over Streamable HTTP
without installing anything. It serves one fictional button guide, can read only
that guide, and is not part of the npm package.

```sh
(cd server && npm ci && npm run demo)    # then open http://localhost:3000
```

The guide is [`server/demo/button.html`](server/demo/button.html); edit its text and
the answers change.

To host it on Vercel, import this repository as a new project and set **Root
Directory** to `server`. [`server/vercel.json`](server/vercel.json) sets the rest: it
builds the server and sends every path to one function,
[`server/api/demo.js`](server/api/demo.js). The MCP URL and citations use the project's
production domain, which Vercel provides in its system environment variables. Set
`PUBLIC_BASE_URL` to an `https://` origin only to override that.

## Trademarks and third-party material

Library and product names in this repository, such as Mantine, Primer, Carbon,
Fluent, GOV.UK and Storybook, are used only to show which packages and formats the
server works with. They belong to their owners, who are not affiliated with this
project and do not endorse it. The example design guide and its values are
fictional.

This project's own code is released under the [MIT License](LICENSE). Material
from others that appears in this repository's documentation:

| Material | Where | Source and license |
|---|---|---|
| Summary of GOV.UK button guidance and the heading "Warning buttons" | [`docs/examples/govuk-account-deletion.md`](docs/examples/govuk-account-deletion.md) | [GOV.UK Design System](https://design-system.service.gov.uk/components/button/). Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). |
| Two prop descriptions from Fluent UI's type declarations | [`docs/reference.md`](docs/reference.md#get_component_props) | `@fluentui/react-button` 9.11.4, Copyright (c) Microsoft Corporation, MIT License (its text ships in the package's `LICENSE` file). |

None of this material is included in the npm package. The Fluent example reads
Microsoft's pages live and does not copy them. The npm dependencies (for example
`@modelcontextprotocol/sdk`, `zod`, `yaml`, `parse5`) are not bundled: npm
installs them separately, each with its own license.
