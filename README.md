# design-system-mcp

An [MCP](https://modelcontextprotocol.io) server that tells a coding agent (such
as Claude Code) what a project's design system really is, so the code it writes
uses the project's real tokens and components instead of guesses.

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

## Use your own design system

The public demo only serves Fernhollow. To use your own design system, run the
npm package,
[`@mansi8140/design-system-mcp`](https://www.npmjs.com/package/@mansi8140/design-system-mcp),
which runs on your computer and reads the UI library installed in your project. You need
**Node.js 22.12 or later**. (Version 0.2.0 declares Node 20, but on Node 20 some npm
versions install a dependency that requires 22.12.)

| What you want | Which build has it | Setup |
|---|---|---|
| Guidance from one page, a token file by URL, components from the UI library you name | **npm 0.2.0** | [One file](#one-file) |
| Guidance from several pages you list, local token files, Storybook links, named intents | **npm 0.2.0** | [Two files](#two-files) |
| Guidance found from your documentation's homepage (`DESIGN_DOCS_URL`) | **Unreleased build** | [One design-system URL](#unreleased-one-design-system-url) |
| Components looked up from your code's own imports, with no library setting | **Unreleased build** | [No library name](#unreleased-no-library-name-for-code-that-imports-it) |

### One file

> **Works with npm 0.2.0.** Version 0.1.0 does not read these `env` settings.

Save this as `.mcp.json` in your project's root folder, next to its `package.json`. It works as
is in a project that has Microsoft's Fluent library installed; change the values in `env` to your own:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@mansi8140/design-system-mcp@0.2.0"],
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
| `DESIGN_TOKENS_URL` | Not in the example; add it if you have one. The HTTPS address of your token file itself (W3C design-token JSON or a DESIGN.md guide), not a page about tokens. |

Each value is optional: leave out a line you don't need. Start your MCP client from the
project's root folder, because the server looks for the library there. In Claude Code, run
`claude` in that folder, approve the `design-system` server, and ask:

> When should a button be primary, and which props does our Button accept? Cite the sources.

The page counts as evidence only for what its title and headings cover. Ask a Button page
about date pickers, or a page that never mentions iOS about iOS, and the answer should be
that your guidance doesn't say. For the exact rules, see the [reference](docs/reference.md#environment-variables).

### Two files

> **Works with npm 0.2.0**, and with 0.1.0.

Use it when you have several guidance pages, one for each component and platform, or need other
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
      "args": ["-y", "@mansi8140/design-system-mcp@0.2.0"]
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

For design tokens, Storybook links, named intents, several libraries
or a shared guidance list, see the [configuration reference](docs/reference.md#configuration).

## Unreleased: one design-system URL

> **Works only with the unreleased build**, which you make from this repository. npm 0.2.0 ignores
> `DESIGN_DOCS_URL`. The file you build is also named 0.2.0 until the next release; it is not the npm package.

Give the server the address of your design system's documentation, and ask design questions
without knowing which page answers them. From a clone of this repository, build the package first (skip this if
you were given the `.tgz` file):

```sh
cd server && npm install && npm pack
```

Then save this as `.mcp.json` in your project's root folder, with the full path of the `.tgz`
file that command made and your own address:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "--package=/full/path/to/mansi8140-design-system-mcp-0.2.0.tgz", "design-system-mcp"],
      "env": {
        "DESIGN_DOCS_URL": "https://design.example.com/"
      }
    }
  }
}
```

Start `claude` in that folder, approve the `design-system` server, and ask an ordinary question:

> Our settings screen lets someone delete their account in two steps. How should we present the first action and the final confirmation? Cite the guidance you used.

- **What is read:** pages on that site, found through its links and sitemap. If the address has a
  path, such as `https://example.com/design/`, only pages under that path are read.
- **Pages built with JavaScript** are opened in a hidden browser: your installed Google Chrome or
  Microsoft Edge, with nothing to set up. Without either, run this once (about 210 MB):
  `npx -y playwright-core@1.66.1 install chromium-headless-shell`
- **Time:** the first question about a large site can take 10 to 40 seconds. Follow-up questions
  reuse the pages already read.
- **Pages behind a login** are not supported yet; the answer says so.

If `DESIGN_GUIDANCE_PAGE_URL` is also set, that exact page is used and `DESIGN_DOCS_URL` is not.
Limits and details are in the [reference](docs/reference.md#searching-a-whole-design-system).

## Unreleased: no library name for code that imports it

> **Works only with the unreleased build**: use the [`.mcp.json` above](#unreleased-one-design-system-url), with or without
> `DESIGN_DOCS_URL`. With npm 0.2.0, set `DESIGN_COMPONENT_LIBRARY`.

`DESIGN_COMPONENT_LIBRARY` isn't needed to ask about a component your code already imports. With this in
`src/SettingsFooter.tsx`:

```tsx
import { Button as SaveButton } from '@fluentui/react-components';
```

ask "Does this SaveButton accept `appearance='danger'`?" The answer comes from the version of
`@fluentui/react-components` installed for that file. For new code, set `DESIGN_COMPONENT_LIBRARY` to state a
preference; without one, Claude asks if two of your libraries have the component.
[What is read and what isn't](docs/reference.md#components-from-your-code).

## What it can look up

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

## Run the example from a clone

To work on the server, or to try it with the example app in this repository, you need:

- **Node.js 22.12 or later** and npm.
- **Git**, and read access to this repository.
- **Claude Code** to follow these steps. Any MCP client that can launch a
  stdio server works the same way.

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

To use your own build in another project, set `"command": "node"` and
`"args": ["/absolute/path/to/design-system-mcp/server/dist/index.js"]` in that
project's `.mcp.json`.

## Documentation

| Document | Read it to |
|---|---|
| [How the server works](docs/architecture.md) | Follow a token and a component lookup through the code, and see who does what in a Figma review |
| [Reference](docs/reference.md) | Look up every tool's input and output, the review prompt, flags, `design-system.json`, token formats and component sources |
| [Example: reviewing an account deletion flow with GOV.UK guidance](docs/examples/govuk-account-deletion.md) | See how guidance from `get_design_guidance` led to one approved button change, and what a follow-up review confirmed |
| [Hosted projects](docs/hosted-projects.md) | Change the two-project demo's shared guidance, tokens and library versions |
| [`server/README.md`](server/README.md) | Read the npm package's page: setup with `npx`, options and tools |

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
(cd server && npm test)                            # build with the hosted demo, then run the end-to-end tests over MCP
(cd server && npm pack --pack-destination /tmp)    # build the npm package, to inspect it
```

The tests start the built server over stdio, as an MCP client would, and serve
token, catalog, Storybook and guidance URLs from a local HTTPS server. Building the hosted
demo's projects downloads their libraries from npm, so `npm test` needs network access or a
filled npm cache. The tests also need `openssl` on your `PATH` to create that server's
temporary certificate.

The tests of `DESIGN_DOCS_URL` also need Google Chrome, Microsoft Edge or Playwright's browser (`npx -y
playwright-core@1.66.1 install chromium-headless-shell`). To try that setting by hand, serve
their fictional design system with `node server/test/support/quillhaven.mjs 9443`; it prints its
address and the certificate to trust with `NODE_EXTRA_CA_CERTS`.

### Hosted demo

A small web service lets people try the server over Streamable HTTP without
installing anything. `/mcp` answers from one fictional button guide.
`/projects/booking/mcp` and `/projects/check-in/mcp` add shared tokens and each
project's own component versions, all set in one file; see
[Hosted projects](docs/hosted-projects.md). It reads only its bundled sources and is
not part of the npm package.

```sh
(cd server && npm ci && npm run demo)    # then open http://localhost:3000
```

The guide is [`server/demo/button.html`](server/demo/button.html); edit its text and
the answers change.

To host it on Vercel, import this repository as a new project and set **Root
Directory** to `server`. [`server/vercel.json`](server/vercel.json) sets the rest: it
builds the server and the projects' declarations, and sends every path to one function,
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
| Type declarations of Primer React and its dependencies, copied into the hosted demo by its build and not stored in this repository | hosted demo only | [`server/demo/THIRD_PARTY_NOTICES.md`](server/demo/THIRD_PARTY_NOTICES.md). Primer React is Copyright (c) GitHub, Inc., MIT License. |

None of this material is included in the npm package. The Fluent example reads
Microsoft's pages live and does not copy them. The npm dependencies (for example
`@modelcontextprotocol/sdk`, `zod`, `yaml`, `parse5`) are not bundled: npm
installs them separately, each with its own license.
