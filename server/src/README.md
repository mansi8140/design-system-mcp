# Server source: reading order

Read the files in this order. Each one only uses files listed above it, plus
`shared/`. About 6,600 lines in all.

| # | File | What it does | Lines |
|---|---|---|---|
| 1 | [`index.ts`](index.ts) | Command line: reads the flags (`--project`, `--config`, `--tokens-url`, `--library`, `--guidance-url`), adds the environment's settings, checks them, and starts the server over stdio. | 82 |
| 2 | [`server.ts`](server.ts) | Creates the MCP server, then registers the tools and the prompt. Nothing else. | 21 |
| 3 | [`tools.ts`](tools.ts) | The six tools: their names, descriptions, input and output schemas, and which lookup function each one calls. `toolResult` turns a thrown error into a tool error the agent can read. | 488 |
| 4 | [`config.ts`](config.ts) | `loadConfig`: reads `design-system.json`, lays the flags and environment settings over it, and validates it. Every lookup starts here. | 299 |
| | **Tokens** | | |
| 5 | [`tokens/tokens.ts`](tokens/tokens.ts) | `get_design_token` and `list_design_tokens`: reads the token files or URL into one map of name → value and source. | 285 |
| 6 | [`tokens/designMd.ts`](tokens/designMd.ts) | Turns a Markdown design guide (YAML front matter plus prose) into token JSON. | 89 |
| | **Components** | | |
| 7 | [`components/components.ts`](components/components.ts) | `resolve_component` and `list_components`: looks an intent up and adds the import statement and installed version. `findComponent` is the same lookup for `get_component_props`: the code's import first, then the configuration, then the app's only library with that name. | 424 |
| 8 | [`components/componentSources.ts`](components/componentSources.ts) | `loadCatalog`: merges the library, the catalog URL and inline mappings into one map, in that order of priority. | 159 |
| 9 | [`components/npmLibrary.ts`](components/npmLibrary.ts) | Finds the components a package exports by reading its `.d.ts` files, without running its code, following re-exports into the packages it depends on. `openDeclarations` gives `get_component_props` the same reader. The longest file. | 766 |
| 10 | [`components/props.ts`](components/props.ts) | `get_component_props`: finds a component's props type from its declaration and reads its members, types, literal choices and documented defaults; reports what it cannot read as unresolved. | 602 |
| 11 | [`components/storybook.ts`](components/storybook.ts) | Reads a Storybook's `index.json` for docs links. | 128 |
| 12 | [`components/packages.ts`](components/packages.ts) | `getInstalledVersion`: finds a package in `node_modules` and reads its version. | 34 |
| | [`components/componentUse.ts`](components/componentUse.ts) | What a name in existing code stands for, read from its import, and which of an app's libraries export a name. | 206 |
| | [`components/sourceImports.ts`](components/sourceImports.ts) | Reads the imports and exports of a project's own files, as text, and follows them to a package or a local component. | 209 |
| | **Guidance** | | |
| 13 | [`guidance/guidance.ts`](guidance/guidance.ts) | `get_design_guidance`: reads the page list (local or `--guidance-url`), picks the pages for a component and platform, and returns their excerpts. `askGuidancePage` does the same for the one page set by `DESIGN_GUIDANCE_PAGE_URL`. | 327 |
| 14 | [`guidance/pageScope.ts`](guidance/pageScope.ts) | For that one page: which sections may answer a question, judged by the page's own heading, title and text. | 166 |
| 15 | [`guidance/htmlSections.ts`](guidance/htmlSections.ts) | Splits an HTML page into headings and the text under each, leaving out navigation. | 235 |
| 16 | [`guidance/search.ts`](guidance/search.ts) | Ranks the sections that match a query. | 94 |
| 17 | [`guidance/docsAnswer.ts`](guidance/docsAnswer.ts) | `askDocsSite`: `get_design_guidance` for the whole design system set by `DESIGN_DOCS_URL`. Picks excerpts from several pages, or says what was searched. | 204 |
| 18 | [`guidance/docsSite.ts`](guidance/docsSite.ts) | Finds and reads that site's pages from its links and sitemap, within limits, and keeps them for follow-up questions. | 476 |
| 19 | [`guidance/docsScope.ts`](guidance/docsScope.ts) | Which addresses belong to the site, and which look like a sign-in page. | 66 |
| 20 | [`guidance/docsSearch.ts`](guidance/docsSearch.ts) | Ranks excerpts across pages, with related interface words. | 257 |
| 21 | [`guidance/render.ts`](guidance/render.ts) | Runs a page's scripts in a headless browser already on the computer. | 145 |
| | **Prompt** | | |
| 22 | [`prompts.ts`](prompts.ts) | The `review_figma_frame` prompt: its text, filled in with the project's intents and tokens, and its registration. | 158 |
| | **Hosted demo** (not in the npm package) | | |
| 23 | [`demo/projects.ts`](demo/projects.ts) | Validates [`../demo/design-system.config.json`](../demo/design-system.config.json) and turns one project into the `ConfigSource` the regular tools read. | 162 |
| 24 | [`demo/app.ts`](demo/app.ts) | The demo's HTTP service: the pages and bundled sources in [`../demo`](../demo), `/mcp` with only `get_design_guidance`, and `/projects/<id>/mcp` with all six tools. On Vercel, [`../api/demo.js`](../api/demo.js) runs it. | 214 |
| 25 | [`demo/prepare.ts`](demo/prepare.ts) | Build step: gets each project's exact library versions, keeps their declarations, and checks that every project can answer. | 120 |
| 26 | [`demo/index.ts`](demo/index.ts) | Reads `PORT` and `PUBLIC_BASE_URL` and starts the demo as its own server, for local use. | 34 |
| | **Shared** | | |
| | [`shared/errors.ts`](shared/errors.ts) | `ResolveError`: an error whose message is shown to the agent. `FetchError` adds why a URL could not be read. | 12 |
| | [`shared/fetchUrl.ts`](shared/fetchUrl.ts) | HTTPS-only fetching with a timeout, each redirect checked before it is followed, and `redactUrl` for URLs in error messages. Used for token URLs, catalogs, Storybook and guidance pages. | 182 |

To follow one request, start in `tools.ts`: find the tool's name, and the last
line of its registration names the function that does the work. The
[architecture guide](../../docs/architecture.md) walks through a token lookup
and a component lookup step by step.

The tests in [`../test`](../test) start the built server and call it over MCP,
one file per behavior.
