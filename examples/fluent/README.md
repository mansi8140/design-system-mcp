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
