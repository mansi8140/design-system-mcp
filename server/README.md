# @mansi8140/design-system-mcp

An MCP server that tells coding agents what a project's design system really is:

- **Design tokens** from a URL or local files: W3C design-token JSON, or a Markdown
  design guide (DESIGN.md). Each value comes back with its source.
- **Components** of the UI library installed in the project, with the exact installed
  version and the import statement to use. They are read from the package's
  TypeScript declarations; the library's code is never run.

Requires Node.js 20 or later.

## Use it in Claude Code

Add this to the `.mcp.json` at the root of your project, and start `claude` from
that folder:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@mansi8140/design-system-mcp@0.1.0",
        "--tokens-url", "https://www.shadcn.io/design/american-airlines/raw",
        "--library", "@mantine/core"
      ]
    }
  }
}
```

- `--tokens-url`: an HTTPS URL returning W3C design-token JSON or a DESIGN.md guide.
- `--library`: the npm package of the UI library **installed in your project**
  (run `npm install @mantine/core` first). Versions come from your `node_modules`.

Use either flag alone, or both. The two are independent sources: the example URL
is an AA-inspired guide published on shadcn.io (not an official American Airlines
file), and Mantine is a general-purpose React library unrelated to it.

## Options

```
design-system-mcp [--project <dir>] [--config <file>] [--tokens-url <https-url>] [--library <npm-package>]
```

| Option | Meaning |
|---|---|
| `--project <dir>` | Project whose `node_modules` and config are used. Defaults to `$DESIGN_SYSTEM_PROJECT`, then the current directory. |
| `--config <file>` | Config file. Defaults to `<project>/design-system.json`. Optional when a flag below is given. |
| `--tokens-url <https-url>` | Token source. Replaces `tokens` from the config file. |
| `--library <npm-package>` | UI library installed in the project. Replaces `library` from the config file. |

A `design-system.json` adds what flags can't express: local token files, a
Storybook link for docs pages, a shared component catalog URL, and named design
intents such as `primary-action`. Its JSON schema ships in this package as
`design-system.schema.json`. When both exist, each flag replaces only its own
setting.

```json
{
  "$schema": "./node_modules/@mansi8140/design-system-mcp/design-system.schema.json",
  "library": { "package": "@primer/react", "storybook": "https://primer.style/react/storybook" },
  "components": { "primary-action": { "package": "@primer/react", "export": "Button" } },
  "tokens": { "files": ["tokens/color.json"] }
}
```

## Tools and prompts

| Name | What it does |
|---|---|
| `get_design_token` | One token by dotted name (`colors.primary`): its value, type, description and source. |
| `list_design_tokens` | Token names and types, optionally under a prefix such as `colors`. |
| `list_components` | Every component the project can use, with intent, import, installed version and source. Optional `query` filter. |
| `resolve_component` | One component by design intent (`primary-action`) or name (`ActionIcon`). |
| `review_figma_frame` (prompt) | Reviews a Figma frame against the project's components and tokens, using a connected Figma MCP server. |

A component whose package is not installed is still listed, with `"installed": false`
and `"version": null`.
