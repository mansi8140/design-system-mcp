# Server source: reading order

Read the files in this order. Each one only uses files listed above it, plus
`shared/`. About 4,400 lines in all.

| # | File | What it does | Lines |
|---|---|---|---|
| 1 | [`index.ts`](index.ts) | Command line: reads the flags (`--project`, `--config`, `--tokens-url`, `--library`, `--guidance-url`), adds the environment's settings, checks them, and starts the server over stdio. | 77 |
| 2 | [`server.ts`](server.ts) | Creates the MCP server, then registers the tools and the prompt. Nothing else. | 21 |
| 3 | [`tools.ts`](tools.ts) | The six tools: their names, descriptions, input and output schemas, and which lookup function each one calls. `toolResult` turns a thrown error into a tool error the agent can read. | 347 |
| 4 | [`config.ts`](config.ts) | `loadConfig`: reads `design-system.json`, lays the flags and environment settings over it, and validates it. Every lookup starts here. | 268 |
| | **Tokens** | | |
| 5 | [`tokens/tokens.ts`](tokens/tokens.ts) | `get_design_token` and `list_design_tokens`: reads the token files or URL into one map of name → value and source. | 285 |
| 6 | [`tokens/designMd.ts`](tokens/designMd.ts) | Turns a Markdown design guide (YAML front matter plus prose) into token JSON. | 89 |
| | **Components** | | |
| 7 | [`components/components.ts`](components/components.ts) | `resolve_component` and `list_components`: looks an intent up and adds the import statement and installed version. `resolveComponentMapping` is the same lookup, also returning the mapping, for `get_component_props`. | 163 |
| 8 | [`components/componentSources.ts`](components/componentSources.ts) | `loadCatalog`: merges the library, the catalog URL and inline mappings into one map, in that order of priority. | 158 |
| 9 | [`components/npmLibrary.ts`](components/npmLibrary.ts) | Finds the components a package exports by reading its `.d.ts` files, without running its code, following re-exports into the packages it depends on. `openDeclarations` gives `get_component_props` the same reader. The longest file. | 709 |
| 10 | [`components/props.ts`](components/props.ts) | `get_component_props`: finds a component's props type from its declaration and reads its members, types, literal choices and documented defaults; reports what it cannot read as unresolved. | 514 |
| 11 | [`components/storybook.ts`](components/storybook.ts) | Reads a Storybook's `index.json` for docs links. | 128 |
| 12 | [`components/packages.ts`](components/packages.ts) | `getInstalledVersion`: finds a package in `node_modules` and reads its version. | 34 |
| | **Guidance** | | |
| 13 | [`guidance/guidance.ts`](guidance/guidance.ts) | `get_design_guidance`: reads the page list (local or `--guidance-url`), picks the pages for a component and platform, and returns their excerpts. `askGuidancePage` does the same for the one page set by `DESIGN_GUIDANCE_PAGE_URL`. | 327 |
| 14 | [`guidance/pageScope.ts`](guidance/pageScope.ts) | For that one page: which sections may answer a question, judged by the page's own heading, title and text. | 166 |
| 15 | [`guidance/htmlSections.ts`](guidance/htmlSections.ts) | Splits an HTML page into headings and the text under each, leaving out navigation. | 214 |
| 16 | [`guidance/search.ts`](guidance/search.ts) | Ranks the sections that match a query. | 91 |
| | **Prompt** | | |
| 17 | [`prompts.ts`](prompts.ts) | The `review_figma_frame` prompt: its text, filled in with the project's intents and tokens, and its registration. | 153 |
| | **Hosted demo** (not in the npm package) | | |
| 18 | [`demo/projects.ts`](demo/projects.ts) | Validates [`../demo/design-system.config.json`](../demo/design-system.config.json) and turns one project into the `ConfigSource` the regular tools read. | 162 |
| 19 | [`demo/app.ts`](demo/app.ts) | The demo's HTTP service: the pages and bundled sources in [`../demo`](../demo), `/mcp` with only `get_design_guidance`, and `/projects/<id>/mcp` with all six tools. On Vercel, [`../api/demo.js`](../api/demo.js) runs it. | 214 |
| 20 | [`demo/prepare.ts`](demo/prepare.ts) | Build step: gets each project's exact library versions, keeps their declarations, and checks that every project can answer. | 120 |
| 21 | [`demo/index.ts`](demo/index.ts) | Reads `PORT` and `PUBLIC_BASE_URL` and starts the demo as its own server, for local use. | 34 |
| | **Shared** | | |
| | [`shared/errors.ts`](shared/errors.ts) | `ResolveError`: an error whose message is shown to the agent. | 2 |
| | [`shared/fetchUrl.ts`](shared/fetchUrl.ts) | HTTPS-only fetching with a timeout, each redirect checked before it is followed, and `redactUrl` for URLs in error messages. Used for token URLs, catalogs, Storybook and guidance pages. | 161 |

To follow one request, start in `tools.ts`: find the tool's name, and the last
line of its registration names the function that does the work. The
[architecture guide](../../docs/architecture.md) walks through a token lookup
and a component lookup step by step.

The tests in [`../test`](../test) start the built server and call it over MCP,
one file per behavior.
