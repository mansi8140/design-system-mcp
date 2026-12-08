# Server source: reading order

Read the files in this order. Each one only uses files listed above it, plus
`shared/`. About 1,800 lines in all.

| # | File | What it does | Lines |
|---|---|---|---|
| 1 | [`index.ts`](index.ts) | Command line: reads the flags (`--project`, `--config`, `--tokens-url`, `--library`), checks them, and starts the server over stdio. | 60 |
| 2 | [`server.ts`](server.ts) | Creates the MCP server, then registers the tools and the prompt. Nothing else. | 21 |
| 3 | [`tools.ts`](tools.ts) | The four tools: their names, descriptions, input and output schemas, and which lookup function each one calls. `toolResult` turns a thrown error into a tool error the agent can read. | 140 |
| 4 | [`config.ts`](config.ts) | `loadConfig`: reads `design-system.json`, lays the flags over it, and validates it. Every lookup starts here. | 184 |
| | **Tokens** | | |
| 5 | [`tokens/tokens.ts`](tokens/tokens.ts) | `get_design_token` and `list_design_tokens`: reads the token files or URL into one map of name → value and source. | 223 |
| 6 | [`tokens/designMd.ts`](tokens/designMd.ts) | Turns a Markdown design guide (YAML front matter plus prose) into token JSON. | 89 |
| | **Components** | | |
| 7 | [`components/components.ts`](components/components.ts) | `resolve_component` and `list_components`: looks an intent up and adds the import statement and installed version. | 131 |
| 8 | [`components/componentSources.ts`](components/componentSources.ts) | `loadCatalog`: merges the library, the catalog URL and inline mappings into one map, in that order of priority. | 143 |
| 9 | [`components/npmLibrary.ts`](components/npmLibrary.ts) | Finds the components a package exports by reading its `.d.ts` files, without running its code. The longest file; read it last. | 453 |
| 10 | [`components/storybook.ts`](components/storybook.ts) | Reads a Storybook's `index.json` for docs links. | 128 |
| 11 | [`components/packages.ts`](components/packages.ts) | `getInstalledVersion`: finds a package in `node_modules` and reads its version. | 30 |
| | **Prompt** | | |
| 12 | [`prompts.ts`](prompts.ts) | The `review_figma_frame` prompt: its text, filled in with the project's intents and tokens, and its registration. | 111 |
| | **Shared** | | |
| | [`shared/errors.ts`](shared/errors.ts) | `ResolveError`: an error whose message is shown to the agent. | 2 |
| | [`shared/fetchUrl.ts`](shared/fetchUrl.ts) | HTTPS-only fetching with a timeout, used for token URLs, catalogs and Storybook. | 65 |

To follow one request, start in `tools.ts`: find the tool's name, and the last
line of its registration names the function that does the work. The
[architecture guide](../../docs/architecture.md) walks through a token lookup
and a component lookup step by step.

The tests in [`../test`](../test) start the built server and call it over MCP,
one file per behavior.
