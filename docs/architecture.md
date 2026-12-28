# How the server works

The server is a small Node.js program that a coding agent (here, Claude Code)
starts and talks to over stdio using the Model Context Protocol. The agent sends
a tool call; the server reads the project's configuration and sources, and
returns JSON. The server never edits files, never calls Figma, and never runs the
UI library's code.

```
 You ──ask──▶ Coding agent (Claude Code) ──tool call (stdio)──▶ design-system server
                                                                   │ reads, on every call:
                                                                   ├─ design-system.json and flags
                                                                   ├─ token files or the token URL
                                                                   ├─ the guidance pages (when asked for guidance)
                                                                   └─ the project's node_modules
 You ◀─answer── Coding agent ◀──────────── JSON result ────────────┘
```

The hosted demo runs the same tools over HTTP, with its projects' settings and
sources bundled instead of read from your disk; see
[Hosted projects](hosted-projects.md).

## Reading order

Each file is short; reading them in this order follows a request from start to finish. [`server/src/README.md`](../server/src/README.md) lists every source file in the same order, with its size.

1. [`.mcp.json`](../.mcp.json): how Claude Code starts the server for this repo (`node server/dist/index.js --project examples/react`).
2. [`examples/react/design-system.json`](../examples/react/design-system.json): the example project's settings: one UI library, one named intent, two token files.
3. [`server/src/index.ts`](../server/src/index.ts): reads the command-line flags, checks them, and starts the server.
4. [`server/src/server.ts`](../server/src/server.ts): creates the server, then registers the tools and the prompt.
5. [`server/src/tools.ts`](../server/src/tools.ts): the six tools, their schemas, and the lookup function each one calls; `toolResult` turns any error into a tool error the agent can read.
6. [`server/src/config.ts`](../server/src/config.ts): `loadConfig` reads `design-system.json`, applies flags on top, and validates the result.
7. Tokens: [`server/src/tokens/tokens.ts`](../server/src/tokens/tokens.ts) (the token tools), [`server/src/tokens/designMd.ts`](../server/src/tokens/designMd.ts) (Markdown design guides), [`server/src/shared/fetchUrl.ts`](../server/src/shared/fetchUrl.ts) (HTTPS fetching shared with the catalog and Storybook).
8. Components: [`server/src/components/components.ts`](../server/src/components/components.ts) (the component tools), [`server/src/components/componentSources.ts`](../server/src/components/componentSources.ts) (merges every component source), [`server/src/components/npmLibrary.ts`](../server/src/components/npmLibrary.ts) (finds components in a package's `.d.ts` files), [`server/src/components/storybook.ts`](../server/src/components/storybook.ts) (docs links), [`server/src/components/packages.ts`](../server/src/components/packages.ts) (installed versions).
9. Guidance: [`server/src/guidance/guidance.ts`](../server/src/guidance/guidance.ts) (the guidance tool), [`server/src/guidance/htmlSections.ts`](../server/src/guidance/htmlSections.ts) (splits a page into sections), [`server/src/guidance/search.ts`](../server/src/guidance/search.ts) (matches a query). For a whole design system (`DESIGN_DOCS_URL`, unreleased): [`docsSite.ts`](../server/src/guidance/docsSite.ts) finds and reads the pages, [`docsScope.ts`](../server/src/guidance/docsScope.ts) says which are allowed, [`render.ts`](../server/src/guidance/render.ts) runs their scripts in a browser, and [`docsSearch.ts`](../server/src/guidance/docsSearch.ts) and [`docsAnswer.ts`](../server/src/guidance/docsAnswer.ts) choose the excerpts.
10. [`server/src/prompts.ts`](../server/src/prompts.ts): the Figma review prompt's text and registration.
11. Tests, which show each behavior end to end: start with [`server/test/get_design_token.test.mjs`](../server/test/get_design_token.test.mjs) and [`server/test/resolve_component.test.mjs`](../server/test/resolve_component.test.mjs).

The [`server/src/shared/`](../server/src/shared) folder holds what both sides use: `ResolveError` in [`errors.ts`](../server/src/shared/errors.ts), the error type whose message is shown to the agent, and HTTPS fetching in [`fetchUrl.ts`](../server/src/shared/fetchUrl.ts).

## A token lookup, step by step

You ask Claude Code: *"What color should primary buttons use?"*

1. **The agent picks a tool (agent).** From the tool descriptions, Claude decides to call `get_design_token` with `{ "name": "colors.primary" }`. If it doesn't know the name yet, it may call `list_design_tokens` first. Depending on your Claude Code permission settings, you may be asked to allow the call.
2. **The call reaches the server (automatic).** Claude Code sends the call over stdio. The handler in [`tools.ts`](../server/src/tools.ts) calls `getDesignToken` in [`tokens.ts`](../server/src/tokens/tokens.ts), wrapped in `toolResult`.
3. **The settings are read (automatic).** `loadConfigured` calls `loadConfig` in [`config.ts`](../server/src/config.ts), which reads [`examples/react/design-system.json`](../examples/react/design-system.json) from disk on this call, applies any flag or environment variable, and validates it. Its `tokens` setting lists `src/tokens.json` and `example.design.md`.
4. **The token sources are read (automatic).** `loadFiles` reads each file, relative to the config file:
   - `src/tokens.json` is W3C token JSON: `collect` walks it and records `color.primary`.
   - `example.design.md` ends in `.md`, so `parseDesignMd` in [`designMd.ts`](../server/src/tokens/designMd.ts) reads its YAML front matter (`colors`, `typography`, `rounded`, `spacing`). The value of `colors.primary` comes from the front matter; its description comes from the guide's **Primary** bullet, which refers to `{colors.primary}`.

   Each token is stored with its source: the file path relative to the project, or the URL when `tokens.url` is used (then `loadUrl` fetches it through [`fetchUrl.ts`](../server/src/shared/fetchUrl.ts)). A name defined twice is an error.
5. **The token is looked up (automatic).** `getDesignToken` finds `colors.primary`. An unknown name becomes an error listing the known names; a composite value (such as a typography style) becomes an error saying it isn't supported yet.
6. **The result goes back (automatic).** `toolResult` returns it as JSON text and as `structuredContent`:

   ```json
   {
     "name": "colors.primary",
     "value": "#2b6cb0",
     "source": "example.design.md",
     "type": "color",
     "description": "Primary: the color of primary buttons, links and focus outlines."
   }
   ```

7. **The agent answers you (agent).** Claude uses the value and can cite its source file.

Nothing is cached: edit `example.design.md` and the next call returns the new value.

## A component lookup, step by step

You ask: *"Which Button should I import?"*

1. **The agent picks a tool (agent).** Claude calls `resolve_component` with `{ "intent": "Button" }`. (`list_components` with a `query` is the browsing alternative.)
2. **The call reaches the server (automatic).** The handler in [`tools.ts`](../server/src/tools.ts) calls `resolveComponent` in [`components.ts`](../server/src/components/components.ts).
3. **All component sources are merged (automatic).** `resolveComponent` calls `loadCatalog` in [`componentSources.ts`](../server/src/components/componentSources.ts), which reads the settings with `loadConfig` and builds one map from intent to component, lowest priority first:
   1. **The library.** The example sets `"library": "@mantine/core"`, so `discoverNpmLibrary` in [`npmLibrary.ts`](../server/src/components/npmLibrary.ts) finds the package in `examples/react/node_modules`, opens the type entry point named in its `package.json` (for Mantine, `lib/index.d.mts`), follows its `export` statements through the package's `.d.ts` files, and keeps the exports whose declared type is a React component: 308 of them. Each is keyed by its name in kebab-case (`Button` → `button`). The result is cached per installed version. A Storybook, if configured, would add `docs` links here through [`storybook.ts`](../server/src/components/storybook.ts).
   2. **A catalog URL**, if `catalog.url` is set (not in the example).
   3. **Inline `components`** from `design-system.json`: here `primary-action` → `Button`.
4. **The query is matched (automatic).** `Button` is not a key, so `toIntent` turns it into `button`, which the library provided.
5. **The installed version is read (automatic).** `resolveEntry` calls `getInstalledVersion` in [`packages.ts`](../server/src/components/packages.ts), which walks up from the project to the nearest `node_modules/@mantine/core/package.json`, as Node would, and reads its `version`. It builds the import statement from the mapping (named or default export).
6. **The result goes back (automatic):**

   ```json
   {
     "intent": "button",
     "component": "Button",
     "package": "@mantine/core",
     "import": "import { Button } from '@mantine/core';",
     "source": "library @mantine/core",
     "installed": true,
     "version": "9.9.0"
   }
   ```

   If the package weren't installed, `resolve_component` would return an error saying its installed version is unknown, while `list_components` would still list it with `"installed": false` and `"version": null`.
7. **The agent writes code (agent).** Claude uses that import, and can mention the version.

## The Figma review flow

The review needs **two** MCP servers in the same Claude Code session: a **Figma**
MCP server, which reads designs and which you connect yourself, and **this**
server, which knows the project's tokens and components. This server never
talks to Figma. The coding agent is the only one that talks to both.

| Step | Who | What happens | Automatic, or depends on someone? |
|---|---|---|---|
| 0 | You | Connect a Figma MCP server to Claude Code and sign in to Figma. | **You**, once per setup. Without it, the review stops at step 3. |
| 1 | You | Run `/mcp__design-system__review_figma_frame <frame link with node-id>`. | **You** start every review. |
| 2 | This server | `reviewFigmaFramePrompt` in [`prompts.ts`](../server/src/prompts.ts) returns the review instructions, filled in with the frame link, the project, its named intents, how many components were discovered from each library, and its token names, read from the configuration at that moment. | **Automatic.** The server only returns text; it does not start anything. |
| 3 | Agent, through the Figma connection | Claude reads the frame with the Figma MCP tools and records exact text, colors, fonts, spacing and sizes. If it can't read the frame, it stops and says what is missing. | **Agent**, following the instructions; **Figma connection** must work and have access to the file. |
| 4 | Agent | Claude names the design intent each element serves, from the listed intents, and keeps elements that fit none as missing mappings. | **Agent's judgment.** |
| 5 | Agent → this server | Claude calls `resolve_component` for each intent and `get_design_token` for each value; the server answers each call as in the walkthroughs above. | Calls are the **agent's choice**; each answer is **automatic**. |
| 6 | Agent | Claude shows a proposal: a table of elements, Figma values, components and tokens; missing mappings; design differences, with contrast ratios against WCAG AA; and open decisions as questions. Then it stops. | **Agent**, following the instructions. |
| 7 | You | Approve, change, or reject the proposal, and answer the open decisions. | **You.** Nothing is edited before this. |
| 8 | Agent | Claude makes the approved edits with the returned imports and tokens, runs the project's build, and checks accessibility (role, name, Tab focus, focus indicator, contrast) with the project's tests or with Playwright and axe. It reports the results and does not commit unless asked. | **Agent**; file edits and commands may ask for **your** permission, depending on your Claude Code settings. |

Steps 3 to 8 are instructions to the agent, written in
[`prompts.ts`](../server/src/prompts.ts). The server cannot enforce them; it
only answers tool calls. The parts the server guarantees are the facts: which
components exist, their imports and installed versions, and every token's value
and source.
