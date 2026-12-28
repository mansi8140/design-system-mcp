# Fluent example

Ask usage questions about a Fluent 2 component and get the guidance for your own
platform, with its source, then the exact component to import from the installed
Fluent UI React package. [`design-system.json`](design-system.json) sets up both:

- **Guidance:** two public Microsoft pages, the button guidance for web and for
  iOS. The server reads them when you ask.
- **Components:** `"library": "@fluentui/react-components"` lists every component
  that package exports, read from its installed type declarations. A
  `primary-action` entry under `"components"` shows how a team names an intent
  of its own.

## Start it

From the repository root, build the server once (Node.js 22.12 or later):

```sh
(cd server && npm ci && npm run build)
```

| You want | Install in `examples/fluent` | Why |
|---|---|---|
| Guidance only | nothing | The server reads the pages over HTTPS. Without the package, `list_components` reports that `@fluentui/react-components` is not installed; guidance still works. |
| Component lookup | `npm ci` | Installs `@fluentui/react-components` 9.75.3, the packages it re-exports from (`@fluentui/react-button` and others), and its React peer dependencies. The server only reads their `.d.ts` files; it never runs them. |
| Type-checking JSX | `npm ci` (same) | `typescript` and `@types/react` are dev dependencies, used by `tsc` only. The server doesn't need them. |

For component lookup:

```sh
(cd examples/fluent && npm ci)
```

Then start Claude Code with the server pointed at this example:

```sh
claude --strict-mcp-config --mcp-config '{"mcpServers":{"fluent":{"type":"stdio","command":"node","args":["server/dist/index.js","--project","examples/fluent"]}}}'
```

`--strict-mcp-config` leaves out your other MCP servers, including the one this
repository registers for `examples/react`.

## Ask both questions

> Use the fluent server. On web, for submitting a change versus navigating to
> another page, when does Fluent recommend a button or a link?

> Use the fluent server. On iOS, when Save and Cancel appear together in a
> navigation bar, where does each go?

Claude calls `get_design_guidance` with a component, a platform and a query:

```json
{ "component": "button", "platform": "ios", "query": "Save and Cancel in a navigation bar" }
```

Each excerpt comes back with its heading and the page's URL, so you can check the
answer. Asking for a platform that isn't listed, such as `android`, returns an
error naming the platforms that are; it never falls back to another platform.

## Look up the component

This needs `npm ci` in this folder (see [Start it](#start-it)).

> Use the fluent server. I need a Save button that submits an edit form. What
> does the guidance recommend, and which component do I import?

Claude reads the *Apply versus Save* and *Layout* sections with
`get_design_guidance`, then calls `resolve_component`:

```json
{ "intent": "primary-action" }
```

```json
{
  "intent": "primary-action",
  "component": "Button",
  "import": "import { Button } from '@fluentui/react-components';",
  "source": "design-system.json",
  "installed": true,
  "version": "9.75.3"
}
```

`resolve_component` with `"Button"` or `"button"` returns the same import, found
by discovery (`"source": "library @fluentui/react-components"`), so the mapping
isn't required. Add one when your team wants its own names for intents.

`@fluentui/react-components` declares none of its components itself: it imports
each one from a subpackage and exports it again (`export { Button }`,
`export { Image_2 as Image }`). The server follows those re-exports into the
installed subpackages and lists only the names the public package exports, under
its import path and version, never the subpackage's.

## Share one list between projects

Teams on different machines can use the same approved pages without sharing files.
The design-system team hosts the list once, and each project points at its URL.

**The design-system team** hosts this JSON at an HTTPS address, for example as
`guidance.json`:

```json
{
  "name": "Microsoft Fluent 2",
  "guidance": [
    {
      "component": "button",
      "platform": "web",
      "url": "https://fluent2.microsoft.design/components/web/react/core/button/usage"
    },
    {
      "component": "button",
      "platform": "ios",
      "url": "https://fluent2.microsoft.design/components/ios/core/button/usage"
    }
  ]
}
```

The URL must return the raw JSON, not a web page showing it, and be readable
without signing in.

**Each developer** adds this `.mcp.json` to the root of their own project, with
their path to the built server and the team's URL, and starts `claude` there:

```json
{
  "mcpServers": {
    "design-system": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/to/design-system-mcp/server/dist/index.js",
        "--guidance-url", "https://design.example.com/guidance.json"
      ]
    }
  }
}
```

No `design-system.json` is needed. To add Android, the design-system team adds one
entry to the hosted file. Every project sees it on its next question, without a
restart, once the host serves the new version; some hosts cache files for a few
minutes.

If a project also has its own `guidance` list, `--guidance-url` replaces it; the
two are not merged. The project's component library, tokens and other settings
stay its own. If the hosted file can't be read, the tool reports the problem
instead of using the local list.

## Use your own documentation

Replace the entries in `design-system.json` with your company's pages. The
component and platform names are yours to choose:

```json
{
  "name": "Acme",
  "guidance": [
    { "component": "button", "platform": "kiosk", "url": "https://design.acme.com/kiosk/button" },
    { "component": "button", "platform": "android", "url": "https://design.acme.com/android/button" }
  ]
}
```

Each page must be HTTPS, readable without signing in, and have its text in the
HTML rather than added by JavaScript. The
[reference](../../docs/reference.md#design-guidance) lists what is read and the
limits.

Fluent and its documentation belong to Microsoft, which is not affiliated with
this project. The pages are read live and are not copied into this repository.
