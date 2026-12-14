# Fluent example

Ask usage questions about a Fluent 2 component and get the guidance for your own
platform, with its source. [`design-system.json`](design-system.json) lists two
public Microsoft pages: the button guidance for web and for iOS. There is no app
to install; the server reads the pages when you ask.

## Start it

From the repository root, build the server once (Node.js 20 or later):

```sh
(cd server && npm ci && npm run build)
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
