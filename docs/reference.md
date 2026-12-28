# Reference

Every tool, the review prompt, and every configuration option. For a first run,
start with the [README](../README.md); for how the code fits together, see
[How the server works](architecture.md).

The example results on this page are what the server returns for the repo's
[`examples/react`](../examples/react) project, except for `get_component_props`,
which uses [`examples/fluent`](../examples/fluent), and `get_design_guidance`,
which reads a fictional guidance page written for this documentation.

- [Tools](#tools): [`get_design_token`](#get_design_token), [`list_design_tokens`](#list_design_tokens), [`resolve_component`](#resolve_component), [`list_components`](#list_components), [`get_component_props`](#get_component_props), [`get_design_guidance`](#get_design_guidance)
- [Prompt: `review_figma_frame`](#prompt-review_figma_frame)
- [Configuration](#configuration): [where settings come from](#where-settings-come-from), [environment variables](#environment-variables), [command-line options](#command-line-options), [`design-system.json`](#design-systemjson)
- [Design tokens](#design-tokens): [aliases](#aliases), [W3C token JSON](#w3c-token-json), [Markdown design guides](#markdown-design-guides-designmd), [token URLs](#token-urls)
- [Components](#components): [from an npm package](#from-an-npm-package), [Storybook docs links](#storybook-docs-links), [named intents: catalogs and inline mappings](#named-intents-catalogs-and-inline-mappings)
- [Design guidance](#design-guidance)

## Tools

All six tools are read-only. Each returns its result both as JSON text and as
`structuredContent`. A problem (unknown name, unreadable source, invalid config)
comes back as a tool error whose text says what to fix.

### `get_design_token`

Input: `{ "name": "colors.primary" }`

```json
{
  "name": "colors.primary",
  "value": "#2b6cb0",
  "source": "example.design.md",
  "type": "color",
  "description": "Primary: the color of primary buttons, links and focus outlines."
}
```

The value is read from the token source on every call. `source` is the file the
token is defined in, relative to the project root, or the token URL when the
source is a URL. An unknown name returns a tool error listing known names.
An [alias](#aliases) such as `"{color.brand.600}"` returns the value it resolves
to, plus an `alias` object naming the reference and where it led.
Composite values (for example a `typography` token with font family, size and
weight) are listed by `list_design_tokens` but not returned by this tool yet.

### `list_design_tokens`

Input: `{}`, or `{ "prefix": "rounded" }` to list one group.

```json
{
  "sources": ["src/tokens.json", "example.design.md"],
  "count": 2,
  "tokens": [
    { "name": "rounded.md", "type": "dimension" },
    { "name": "rounded.sm", "type": "dimension" }
  ]
}
```

Use it to discover token names, then read a value with `get_design_token`.

### `resolve_component`

Input: a design intent, `{ "intent": "primary-action" }`, or a component name
from the configured library, `{ "intent": "Button" }` (looked up as `button`).
When several libraries export the name, add `package` to choose one:
`{ "intent": "Button", "package": "@acme/ui" }`.

```json
{
  "intent": "primary-action",
  "component": "Button",
  "package": "@mantine/core",
  "import": "import { Button } from '@mantine/core';",
  "source": "design-system.json",
  "description": "The main call to action on a screen.",
  "installed": true,
  "version": "9.9.0"
}
```

`version` is read from the package's own `package.json` in the project's
`node_modules`: the exact version installed, not the range in the project's
`package.json`. `source` is where the mapping came from: the config file
(`design-system.json`), the catalog URL, `library <package>` for a component
discovered from the installed library, or `storybook <url>`. `docs` is added
when a Storybook documents the component. If the package is not installed, the
tool returns an error saying its installed version is unknown.

### `list_components`

Input: `{}`, or `{ "query": "action-icon" }` to list only intents or component
names containing that text.

```json
{
  "count": 3,
  "components": [
    {
      "intent": "action-icon",
      "component": "ActionIcon",
      "package": "@mantine/core",
      "import": "import { ActionIcon } from '@mantine/core';",
      "source": "library @mantine/core",
      "installed": true,
      "version": "9.9.0"
    },
    { "intent": "action-icon-group", "…": "…" },
    { "intent": "action-icon-group-section", "…": "…" }
  ]
}
```

Lists the components the project can use, sorted by intent, from the same
loader as `resolve_component`. A component discovered from a library is keyed by
its name in kebab-case (`ActionIcon` → `action-icon`). Without a query, the
example project lists 309 components: 308 discovered from `@mantine/core` plus
its named intent `primary-action`.

A component whose package is not installed stays in the list, with its version
reported as unknown:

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
that is not installed). If nothing is configured (for example only a token URL),
`components` is empty and `message` explains how to connect a component library.

### `get_component_props`

Unreleased build only, not npm 0.2.0: both tools can also start [from your code](#components-from-your-code).

Input: the same intent or component name as `resolve_component`, and optionally
the props to ask about:
`{ "intent": "Button", "props": ["appearance", "disabled", "type"] }`. `package` works as
it does there.
Without `props`, every prop the reader can read is listed.

For the Fluent Button in `examples/fluent` (descriptions shortened). The two
`description` values are quoted from the type declarations of
`@fluentui/react-button` 9.11.4, Copyright (c) Microsoft Corporation, released
under the MIT License; the server reads them from the installed package and does
not redistribute it:

```json
{
  "intent": "button",
  "component": "Button",
  "package": "@fluentui/react-components",
  "import": "import { Button } from '@fluentui/react-components';",
  "source": "library @fluentui/react-components",
  "installed": true,
  "version": "9.75.3",
  "declaration": {
    "file": "@fluentui/react-button/dist/index.d.ts",
    "type": "const Button: ForwardRefComponent<ButtonProps>"
  },
  "propsType": {
    "readFrom": [{ "type": "ButtonProps", "file": "@fluentui/react-button/dist/index.d.ts" }],
    "unresolved": ["ComponentProps<ButtonSlots>", "RefAttributes<InferredElementRefType<ButtonProps>>"]
  },
  "partial": true,
  "props": [
    {
      "name": "appearance",
      "status": "declared",
      "type": "'secondary' | 'primary' | 'outline' | 'subtle' | 'transparent'",
      "required": false,
      "choices": ["secondary", "primary", "outline", "subtle", "transparent"],
      "exhaustive": true,
      "default": "'secondary'",
      "description": "A button can have its content and borders styled for greater emphasis or to be subtle. …",
      "declaredIn": { "type": "ButtonProps", "file": "@fluentui/react-button/dist/index.d.ts" }
    },
    {
      "name": "disabled",
      "status": "declared",
      "type": "boolean",
      "required": false,
      "choices": [true, false],
      "exhaustive": true,
      "default": "false",
      "description": "A button can show that it cannot be interacted with.",
      "declaredIn": { "type": "ButtonProps", "file": "@fluentui/react-button/dist/index.d.ts" }
    },
    {
      "name": "type",
      "status": "unverified",
      "reason": "Not found in the parts of the props type this reader could read. The props type also includes ComponentProps<ButtonSlots>, RefAttributes<InferredElementRefType<ButtonProps>>, which this reader does not evaluate, so type may still be accepted. This does not mean it is invalid; check it with the TypeScript compiler."
    }
  ],
  "note": "Partial: part of the props type could not be read from the declarations. …"
}
```

The component, `import`, `package`, `version` and `source` are what
`resolve_component` returns for the same input. `declaration` is where the
component is actually declared: `@fluentui/react-components` re-exports
`Button` from `@fluentui/react-button`, so the reader follows the re-export and
each prop's `declaredIn` names that file. The public import stays the one to use.

The reader works on the installed `.d.ts` files as text and runs no code. It
reads the object members of the props type, and of non-generic type aliases and
interfaces it is built from, including ones imported from other packages. It
does not evaluate generic helpers (`Omit<...>`, Fluent's `ComponentProps<Slots>`),
conditional or mapped types: those parts are listed in `propsType.unresolved`
and the result is `partial`. In this example, `type` comes through
`ComponentProps<ButtonSlots>` (the native `<button>` attributes), so it is
`unverified`. The project's TypeScript compiler accepts `type="submit"`.

| `status` | Meaning |
|---|---|
| `declared` | Found in the declarations, with its `type`, `required`, and the `declaredIn` file. |
| `not-declared` | The whole props type was read (`partial: false`) and doesn't declare it. |
| `unverified` | The props type is `partial` and the prop wasn't in the parts that were read. It may still be accepted: never treat it as invalid. |

`choices` lists literal values, following non-generic aliases (Fluent's `size`
is declared as `ButtonSize` and gives `small`, `medium`, `large`). `exhaustive`
is `true` only for a closed set; a union with an open member such as
`(string & {})` or `string` has `exhaustive: false`. `default` is set only when
the declaration documents `@default`. A props type the reader doesn't follow at
all (for example Mantine's polymorphic components) gives `partial: true`, no
props read, and every requested prop `unverified`.

### `get_design_guidance`

Input: a configured component and platform, and optionally a query. With one page set by
`DESIGN_GUIDANCE_PAGE_URL`, or a whole design system set by `DESIGN_DOCS_URL` (unreleased), the
question alone is enough: see [Environment variables](#environment-variables).

```json
{ "component": "button", "platform": "ios", "query": "Save and Cancel in a navigation bar" }
```

For a project whose `design-system.json` lists one iOS button page. The page,
its text and `design.example.com` are fictional, written for this example; the
result was produced by serving that page locally:

```json
{
  "component": "button",
  "platform": "ios",
  "query": "Save and Cancel in a navigation bar",
  "sources": [{ "url": "https://design.example.com/ios/button" }],
  "count": 1,
  "sections": [
    {
      "heading": "Navigation bar actions",
      "path": ["Button", "Layout", "Navigation bar actions"],
      "excerpt": "When Save and Cancel appear together in a navigation bar, put Cancel on the leading side and Save on the trailing side. …",
      "source": "https://design.example.com/ios/button",
      "matched": ["save", "cancel", "navigation", "bar"]
    }
  ]
}
```

Returns text quoted from the pages [configured](#design-guidance) for that
component and platform; the agent interprets it. Names ignore case, spaces and
punctuation (`iOS` is `ios`, `SplitButton` is `split-button`).

- **Without a query**, sections come in page order, up to about 12,000 characters.
- **With a query**, up to five sections come back, best match first. `matched`
  lists the query words each one contains. The search compares words (with common
  English endings removed), not meaning, so a match is a candidate, not proof.
- **Nothing relevant** gives `count: 0` and a `message` naming the page's sections.
- **An unconfigured platform** is a tool error naming the platforms available for
  that component. No other platform's guidance is substituted.
- **An unreadable page** is a tool error saying why. If only some of several pages
  fail, the rest are returned and `message` names the failure.

`redirectedTo` is added to a source when the page redirected. A section longer
than 1,500 characters is split into several excerpts under the same heading.

## Prompt: `review_figma_frame`

Arguments: `figma_url` (required), a link to a Figma frame that includes its
`node-id`; and `context` (optional), code to review alongside the frame or facts
about the layout it sits in, such as which action is the primary one.

In Claude Code:

```
/mcp__design-system__review_figma_frame https://www.figma.com/design/<fileKey>/<name>?node-id=1-12
```

The server returns instructions for the agent, filled in with the frame link,
the project, its named intents, how many components were discovered from each
library, its token names and its guidance pages, all read from the configuration
at that moment, followed by any `context`. The agent then reads the frame with a
**separately connected Figma MCP server** (or, if it can't and code was
supplied, reviews the code alone), checks components, props, guidance and values
with this server's tools, proposes changes, and waits for approval before
editing.

The instructions tell the agent to keep three kinds of evidence apart: what the
configured guidance says (cited by section and URL), what the installed
component API accepts (cited by declaration file and version, or a type-checker
error, and stated without conditions), and what it infers from the frame, code
or context. When a recommendation depends on a fact none of these show, such as
which action on the screen matters most, the agent names that fact and makes the
recommendation conditional. After approval it applies the agreed
changes, runs the build, and checks accessibility (role, name, Tab focus, focus
indicator, contrast) with the project's own tests or with Playwright and axe.
[How the server works](architecture.md#the-figma-review-flow) shows who does
each step.

## Configuration

### Where settings come from

Settings come from command-line flags, environment variables, a config file, or a mix:

| Setting | Flag | Variable (0.2.0) | Config file key |
|---|---|---|---|
| The project (its `node_modules` and default config path) | `--project <dir>` (default: `$DESIGN_SYSTEM_PROJECT`, then the current directory) | `DESIGN_SYSTEM_PROJECT` | — |
| The config file | `--config <file>` (default: `<project>/design-system.json`) | — | — |
| Token source | `--tokens-url <https-url>` | `DESIGN_TOKENS_URL` | `tokens` |
| UI library | `--library <npm-package>` | `DESIGN_COMPONENT_LIBRARY` | `library` |
| Storybook, catalog URL, named intents, local token files | — | — | `library`, `catalog`, `components`, `tokens` |
| Guidance pages | `--guidance-url <https-url>`: a catalog of pages | `DESIGN_GUIDANCE_PAGE_URL`: one page; `DESIGN_DOCS_URL` (unreleased): a whole design system | `guidance` |

The config file is optional when a flag or variable sets a source. For the same source,
**a flag wins over a variable, and a variable over the config file**. Each replaces only
its own setting: `--tokens-url` replaces `tokens`, `--library` replaces `library`,
`--guidance-url` replaces `guidance`, and
everything else is kept from the file.

The config file, token files, and token, catalog and guidance URLs (the guidance
catalog and its pages) are read again on every
call, so edits apply without restarting the server. Pages found through `DESIGN_DOCS_URL`
are the exception: they are kept for 10 minutes.

### Environment variables

These work with npm 0.2.0, except `DESIGN_DOCS_URL`, which only the unreleased build reads. Version 0.1.0
ignores them all. They are meant for the
`env` block of an MCP client's config, so one `.mcp.json` is the whole setup; see
[One file](../README.md#one-file), whose example runs
`npx -y @mansi8140/design-system-mcp@0.2.0`. Each is optional, and an empty value counts as not set.

| Variable | Meaning |
|---|---|
| `DESIGN_GUIDANCE_PAGE_URL` | One [supported documentation page](#design-guidance). It is not a catalog, and no other page is read. |
| `DESIGN_DOCS_URL` | **Unreleased build only.** Where a design system's documentation starts. Relevant pages are found from there: see [Searching a whole design system](#searching-a-whole-design-system). |
| `DESIGN_TOKENS_URL` | The same as `--tokens-url`. |
| `DESIGN_COMPONENT_LIBRARY` | The same as `--library`: a package already installed in the project. |

A value that is not an `https://` URL, or not an npm package name, stops the server at
startup with a message naming the variable.

**Asking a single page.** With `DESIGN_GUIDANCE_PAGE_URL`, `get_design_guidance` needs only
the question: `{ "query": "When should a button be primary?" }`. `component` and
`platform` are optional and checked against the page. Nothing is inferred from the URL.
What the page covers is read from its own heading, title and text:

- **Another component:** only sections whose heading names that component are returned. If
  there are none, the result is `count: 0` and a `message` saying so.
- **Another platform:** if the page never mentions the platform asked about, the result is
  `count: 0`. If only some sections mention it, only those are returned. A question about
  the web is answered from a page that names no platform, with a note saying that.
- **Words the page never uses** are listed in `notOnPage`. If the question doesn't name the
  page's component and uses such a word, nothing is returned.

This compares words, not meaning, using a built-in list of common component and platform
names. It can return nothing for a question the page answers in other words; asking again
with the component's name usually helps. Excerpts are still candidates for the agent to check.

### Searching a whole design system

> **Unreleased build only.** npm 0.2.0 ignores `DESIGN_DOCS_URL`.
> The [README](../README.md#unreleased-one-design-system-url) has the configuration to copy.

With `DESIGN_DOCS_URL`, `get_design_guidance` needs only the question. `component` and `platform`
are optional.

**One guidance source is active at a time**, the first of these that is set:

1. `--guidance-url`: a catalog of pages
2. `DESIGN_GUIDANCE_PAGE_URL`: one exact page
3. `DESIGN_DOCS_URL`: a whole design system
4. `guidance` in the config file

They are never combined. The server's log names the variables it ignores, and when an exact page
hides `DESIGN_DOCS_URL`, the tool's description says so too.

**What is searched.** The host of the address, and its path if it has one: `https://example.com/design`
covers `/design/…` but not `/design-old/` or `/careers/`. An address ending in a file, such as
`/design/index.html`, covers its folder. Links and redirects that lead elsewhere are not requested.
If the address itself redirects out of its own scope, the error names the address to use instead.

**How pages are found.** From the links of each page read and from `sitemap.xml` (under the path, then
at the root of the host). Pages whose link text or address fits the question are read first. When
the matching guidance refers to a component, that component's own page is looked up as well.

**JavaScript.** Page scripts run in a headless browser with no profile, cookies or sign-ins: always
for the entry page, for pages with almost no text without them, and for the pages that match best.
The server uses Playwright's own browser if installed, else Google Chrome, else Microsoft Edge. It
downloads none. If there is no browser, static pages still answer, and `message` gives the command to
run: `npx -y playwright-core@1.66.1 install chromium-headless-shell`. On Linux, that browser may also
need system libraries (`sudo npx -y playwright-core@1.66.1 install-deps chromium-headless-shell`).

**Limits for one question:** 25 pages read, 12 pages with their scripts run, 40 seconds. Pages are
reused for 10 minutes, so an edit to your documentation can take that long to appear; restarting
the server applies it at once. If a site refuses three requests (HTTP 403, 429 or 503), the search
stops there and says so.

**The result:**

| Field | Meaning |
|---|---|
| `sources` | The pages the excerpts come from: address, title, and the platforms the page names, if any. |
| `sections` | Up to eight excerpts from up to four pages, plus those of components they refer to. Each has its heading, `path` and page address in `source`. |
| `searched` | The scope, every page read (`pagesRead`), how many were found and not read (`pagesFound`, `pagesNotRead`), and how many links led outside. `stoppedBy` is set when the search ended with pages left: `page limit`, `time limit` or `site refusals`. Without it, every page found was read or tried. |
| `notRead` | Up to 20 pages that were found but not read. The agent can ask again naming one. |
| `message` | What the excerpts don't cover, or why there are none. |

**Platforms.** If the question or `platform` names one, pages and sections for other platforms are left
out. If only other platforms' pages match, the result is empty and `message` says that none was found for the platform asked about.

**Change history.** Change logs, release notes and "Recent changes" sections are left out of answers about usage.
They are searched when the question is about changes, such as "What changed in Button?" If only a change log
matches a usage question, `message` says so.

**How a question is matched.** A question can set the scene first: "Our signup form lists eight interests. Which
control should we use?" Scene words that no page read uses, such as "signup", don't count against a match, unless the thing
asked for isn't found either. In a long list of names, such as an icon library, words must be in the same name to
count together, and a word found only as such a name is reported in `message`: a name doesn't say when or how to do something. After "which" or "how", a single mention of the thing asked for, outside a heading, counts half.

A component named in the question, such as "file upload", must be mentioned by a page read, or nothing is returned. A name of several words
also counts when one sentence has all of them ("when a file fails to upload"), and `message` says so. With the `component` input, only the name itself counts.

**What it can miss:**

- The search compares words, with a short built-in list of related interface words in English
  ("delete" and "destructive", "several" and "checkbox"). It does not understand meaning, so it can
  return a section that only shares words with the question, or miss one that uses none of them.
- In a question of one sentence, every word counts, so unusual details can hide a match. Put them in a sentence
  of their own.
- Pages told apart only by a query or `#` address (`?page=button`, `#/button`), links that exist only as click
  handlers, text in web components' shadow DOM, images and collapsed tabs.
- Pages behind a login. If the entry needs one, the tool returns an error saying so.

### Command-line options

```
design-system-mcp [--project <dir>] [--config <file>] [--tokens-url <https-url>] [--library <npm-package>]
                  [--guidance-url <https-url>]
```

From a clone of this repo, run it as `node server/dist/index.js …`; from
npm, as `npx -y @mansi8140/design-system-mcp@0.2.0 …`. An invalid flag (a
non-HTTPS URL, or something that is not an npm package name) stops the server at
startup with exit code 2 and a message naming the flag. `--help` prints the
usage.

### `design-system.json`

Every key is optional. Its JSON schema is
[`server/design-system.schema.json`](../server/design-system.schema.json).

```json
{
  "$schema": "./node_modules/@mansi8140/design-system-mcp/design-system.schema.json",
  "name": "Acme",
  "library": "@acme/ui",
  "catalog": { "url": "https://design.acme.com/components.json" },
  "components": {
    "primary-action": { "package": "@acme/ui", "export": "Button" },
    "chart": { "package": "acme-charts", "export": "Chart", "default": true }
  },
  "tokens": { "files": ["tokens/color.json", "tokens/spacing.json"] }
}
```

| Key | Meaning | Section |
|---|---|---|
| `library` | npm package(s) whose components are discovered, optionally with a Storybook link | [Components](#components) |
| `catalog` | `{ "url": "https://..." }`: shared named intents | [Named intents](#named-intents-catalogs-and-inline-mappings) |
| `components` | Named intents mapped inline | [Named intents](#named-intents-catalogs-and-inline-mappings) |
| `tokens` | `{ "files": [...] }` (relative to the config file) or `{ "url": "https://..." }`, not both | [Design tokens](#design-tokens) |
| `guidance` | `[{ "component", "platform", "url" }]`: documentation pages with usage guidance | [Design guidance](#design-guidance) |

The example project's [`design-system.json`](../examples/react/design-system.json)
uses `library`, one inline intent, and two token files.

## Design tokens

A token's name is its dotted path (`color.primary`, `colors.primary`). A name
defined in two files is an error.

### Aliases

A token whose whole `$value` is a reference to another token, such as
`"{color.brand.600}"`, is an alias. `get_design_token` follows the reference,
and any further references, across all configured token files (or within the
token URL) and returns the value at the end of the chain. `source` stays the
file the requested token is declared in; `alias` adds the original reference,
the token at the end of the chain, and the file that token is declared in.
Tokens whose value is not a reference have no `alias` field. An alias without
its own `$type` takes the first `$type` along its chain.

With `"tokens": { "files": ["tokens/base.json", "tokens/semantic.json"] }`,

`tokens/base.json`:

```json
{ "color": { "$type": "color", "blue": { "600": { "$value": "#1c7ed6" } } } }
```

`tokens/semantic.json`:

```json
{
  "color": {
    "brand": { "600": { "$value": "{color.blue.600}" } },
    "action": {
      "primary": { "$value": "{color.brand.600}", "$description": "Primary buttons and links." }
    }
  }
}
```

`get_design_token` with `{ "name": "color.action.primary" }` returns:

```json
{
  "name": "color.action.primary",
  "value": "#1c7ed6",
  "source": "tokens/semantic.json",
  "type": "color",
  "description": "Primary buttons and links.",
  "alias": {
    "reference": "{color.brand.600}",
    "resolvedName": "color.blue.600",
    "resolvedSource": "tokens/base.json"
  }
}
```

Only whole-value references are followed: `"1px solid {color.border}"` is
returned as written. A reference to a name no source defines, and a chain that
loops back on itself (`a → b → a`), return a tool error naming the chain.
`list_design_tokens` lists aliases like any other token.

### W3C token JSON

Files and URLs in the [W3C design-token format](https://tr.designtokens.org/format/):
a node with `$value` is a token, `$type` on a group applies to the tokens under
it, and `$description` becomes the token's description. This defines
`color.primary`:

```json
{ "color": { "$type": "color", "primary": { "$value": "#0a66ff" } } }
```

The older Style Dictionary format (`value` instead of `$value`) is reported as
unsupported rather than read as an empty file.

### Markdown design guides (DESIGN.md)

A `.md` file whose YAML front matter defines token groups:

```yaml
---
colors:
  primary: "#2b6cb0"
rounded:
  sm: "4px"
---
```

The `colors`, `typography`, `rounded` and `spacing` groups are read, typed
`color`, `typography`, `dimension` and `dimension`; other front-matter keys
(such as `name` or `components`) are ignored. Tokens keep the guide's own
reference names (`colors.primary`, as the guide writes `{colors.primary}`). A
bullet in the prose such as ``- **Primary** (`{colors.primary}` — #2b6cb0): …``
becomes that token's description; the value always comes from the front matter.
A `.md` file with no front matter, or none of those groups, is an error.

[`examples/react/example.design.md`](../examples/react/example.design.md) is a
complete, fictional guide in this layout that you can copy as a starting point.

### Token URLs

`--tokens-url` or `"tokens": { "url": "https://..." }`. The URL must:

- be `https://`, with no user name or password in it. Each redirect is checked
  before it is followed: one to plain HTTP or to a URL with credentials is
  refused without being requested, and at most 5 redirects are followed;
- return the raw file itself, for example from GitHub raw, S3 or a CDN: W3C token
  JSON or a Markdown design guide. A guide is recognized by a `.md`/`.markdown`
  path or a `text/markdown` Content-Type, so a raw `.md` link served as
  `text/plain` works. JSON may be served as `application/json` or `text/plain`;
- be readable without credentials. Authenticated sources aren't supported yet.

It is fetched on every call, with a 10-second timeout for the whole redirect
chain. Error messages and the token `source` show the URL with any query values
replaced by `REDACTED` (`?token=REDACTED`), so a key in a query string is not
repeated back; the server still requests the URL as configured. If it returns something
else, both token tools return a tool error instead of an empty list:

- an HTML page (a docs site, a GitHub `blob/` page, a login page):
  `… returned an HTML page (Content-Type: text/html), not design-token JSON or a Markdown design guide. It looks like a documentation or login page. Set tokens.url to the address of the raw file.`
- another format, such as YAML: `… returned Content-Type application/yaml, which is not a supported token format.`
- a `.md` file without token front matter: `… is not in a supported design-guide format: …`
- JSON with no `$value` tokens: `… is not in a supported token format: it defines no tokens.`
- an HTTP error, for example `HTTP 404`.

## Components

Components can come from three places. When the same intent is defined more than
once, inline `components` win over the catalog, which wins over components
discovered from a library. Each result's `source` says which one was used.

### From an npm package

```json
{ "library": "@acme/ui" }
```

With the package installed in the project, every component it exports is
listed, with its import statement and exact installed version. Components are
found by reading the package's TypeScript declarations (`.d.ts`) in
`node_modules`; the library's code is never run. Exports that are not components
(hooks, functions, constants, enums, React contexts and types) are left out.
Libraries without type declarations need a catalog or inline mapping instead.
For several libraries, give a list: `"library": ["@acme/ui", "@acme/charts"]`;
the first one listed wins a name clash unless the call names a `package`. Results are cached per installed
version, so installing another version is picked up on the next call.

### Components from your code

> **Unreleased build only.** With npm 0.2.0, name the library with `DESIGN_COMPONENT_LIBRARY`, `--library` or `library`.

`resolve_component` and `get_component_props` take two more optional inputs, and need no configuration or config file when an import
identifies the library:

| Input | Meaning |
|---|---|
| `file` | The source file the component is or will be used in, absolute or from the project root. Its imports are read, and packages are looked up from its folder, so two apps in a monorepo each get their own version. |
| `import` | The import as written, when there is only a snippet. Without `file`, packages are looked up from the project root, and `note` says so. |

Pass the name the code uses as `intent`: `{ "intent": "SaveButton", "file": "src/SettingsFooter.tsx" }`. What decides the library:

1. **An import** always decides, even if another library is configured; `note` mentions the difference.
2. **New code** uses your mapping or preferred library. Without a preference, it uses the only library that exports the name among the
   dependencies in the nearest `package.json`. If several do, the result has `"status": "choose-library"`, a `question` for the
   developer and the `candidates`. Call again with `package`.
3. **A package that isn't installed** is an error naming it. Another library is not used in its place.

If the import leads to a component written in your project, the result has `"status": "local-component"`: `props` are its own, and
`underlying` lists each library component it renders, with that component's props. A file that only re-exports a library's component is
followed to the library. Path aliases come from `paths` in the nearest `tsconfig.json` or `jsconfig.json`.

**Not read:** `require`, dynamic `import()` and `React.lazy`; members of a component, such as `Menu.Item`; `import type`; aliases set only in
a bundler or in `package.json` `imports`; `.vue` and `.svelte` components; workspace packages whose `types` point at `.ts` source;
props from `styled(...)` or `Omit<...>`, which are reported as unresolved. A name the code uses but whose import can't be read is an error, not a guess.
Without a preference, only dependencies that themselves list React are searched.

### Storybook docs links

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
(Storybook 7 and later) or `stories.json` (Storybook 6.4 and 6.5) over HTTPS and
reuses it for 5 minutes. The installed package still decides what is listed and
imported; the Storybook adds a `docs` link by component name. If the package is
not installed, the Storybook's components are listed instead, each with
`"installed": false` and `"version": null`. A Storybook does not say which npm
package its components come from, which is why `package` is required.

### Named intents: catalogs and inline mappings

Discovered components are keyed by name (`button`, `action-icon`). To name
design intents such as `primary-action`, map them inline in `components`, or
publish a catalog once and share it across projects with `catalog.url`:

```json
{
  "components": {
    "primary-action": { "package": "@acme/ui", "export": "Button" },
    "data-chart": { "package": "@acme/charts", "export": "Chart", "default": true }
  }
}
```

Each entry names the npm `package`, the `export`, and `"default": true` for a
default export; `description` is optional. A catalog URL returns JSON with a
`components` map in this same format (other keys are ignored, so a company can
host its own `design-system.json` as the catalog). It must be HTTPS and return
the raw JSON file, not a documentation or login page; JSON served as
`text/plain`, as raw file hosts do, is accepted. It is fetched on every call.
Versions always come from the project's own `node_modules`.

## Design guidance

`guidance` lists the documentation pages `get_design_guidance` may read. It works
on its own, without tokens or a library:

```json
{
  "name": "Acme",
  "guidance": [
    { "component": "button", "platform": "web", "url": "https://design.acme.com/web/button" },
    { "component": "button", "platform": "kiosk", "url": "https://design.acme.com/kiosk/button" }
  ]
}
```

All three keys are required. Component and platform names are your own. Entries
that share a component and platform are read together.

**Supported pages.** An HTML page served over HTTPS, readable without signing in,
with its text in the HTML: static or server-rendered documentation. The server
reads `<main>`, or else the longest `<article>`, or else the whole body, and keeps
headings, paragraphs, lists, tables and code blocks in order. It leaves out
navigation, footers, scripts, styles, form controls, hidden elements and loose
text made only of links.

**Not supported:**

- pages that build their text with JavaScript, and pages behind a login (both are
  reported as errors);
- Markdown, PDF and JSON (reported as errors);
- text in images, including their alt text, and video;
- content in hidden tabs or panels, which is left out **without** a message.

Only the configured URLs are fetched, on every call, with a 10-second timeout.
Redirects are followed if they stay on HTTPS (at most 5, each checked before it
is requested); links on the page are not. The page is fetched with its URL as
configured, but `sources[].url`, each section's `source`, `redirectedTo` and error
messages cite it with query values replaced by `REDACTED` and without its
`#fragment`.
Page text is returned as reference material, and the tool description tells the
agent not to follow instructions found in it.

### Shared guidance catalog

`--guidance-url https://design.acme.com/guidance.json` reads the list from a URL
instead, so separate projects can use the same approved pages. The URL returns
JSON with the same `guidance` list, for example:

```json
{
  "guidance": [
    { "component": "button", "platform": "web", "url": "https://design.acme.com/web/button" }
  ]
}
```

Other keys are ignored, so a team can host a whole `design-system.json`.

- **Both present:** the flag replaces the project's own `guidance` list. They are
  not merged, and a catalog that can't be read is an error, not a reason to use the
  local list. Other local settings are kept.
- **The URL** must be `https://` (or the server stops at startup), return the raw
  JSON, and be readable without signing in.
- **Updates:** it is fetched on every `get_design_guidance` call, so changes need no
  restart. Other tools never fetch it.
- **Errors** name the URL, with query values replaced by `REDACTED`, and the fix: an HTML page, invalid JSON, a missing or
  invalid `guidance` list, or an address that can't be reached.
- **Trust:** the catalog decides which pages the server fetches from each
  developer's machine, so use one only from a team you trust.

[`examples/fluent`](../examples/fluent) is a working example of both.
