# Hosted projects: one config, several projects

The hosted demo serves two fictional projects, Booking and Check-in. They share
guidance and tokens, and each has its own component libraries at exact versions. A
team lead edits one file in Git. A developer adds one URL to their MCP client, with
nothing to install and no headers or sources to enter.

## The config

[`server/demo/design-system.config.json`](../server/demo/design-system.config.json):

```json
{
  "guidance": [
    {
      "component": "button",
      "platform": "web",
      "guidanceUrl": "/guides/button"
    }
  ],
  "tokensUrl": "/tokens.json",
  "projects": {
    "booking": {
      "displayName": "Booking",
      "componentLibraries": [
        {
          "package": "@primer/react",
          "version": "37.31.0"
        },
        {
          "package": "@fernhollow/booking-ui",
          "version": "1.0.0"
        }
      ]
    },
    "check-in": {
      "displayName": "Check-in",
      "componentLibraries": [
        {
          "package": "@primer/react",
          "version": "36.27.0"
        }
      ]
    }
  }
}
```

| Field | Meaning |
|---|---|
| `guidance` | Shared by every project. One entry per component and platform. |
| `guidanceUrl` | **One documentation page** for the component and platform beside it. It is a page people read; `get_design_guidance` quotes it. |
| `tokensUrl` | **A machine-readable token file** (W3C design-token JSON), shared by every project. It is not a page about tokens. |
| `projects` | The key, such as `booking`, is the project's id in its URL: `/projects/booking/mcp`. |
| `displayName` | The project's name as assistants see it. |
| `componentLibraries` | The project's npm packages, each with one exact `version`. Ranges and tags such as `latest` are refused. |

The two paths are relative to the demo's public origin, so the same file works on
your computer, on a Vercel preview and in production. Answers cite the full address,
such as `https://design-system-mcp-indol.vercel.app/tokens.json`.

## Make a change

| To change | Edit |
|---|---|
| A token, for every project | [`server/demo/tokens.json`](../server/demo/tokens.json) |
| The button guidance, for every project | [`server/demo/button.html`](../server/demo/button.html) |
| A project's library or version, or add a project | the config |

Then rebuild and check it at `http://localhost:3000/projects`:

```sh
(cd server && npm run demo)
```

Commit the change. Vercel runs the same build when it deploys. A mistake in the
config, a version that doesn't exist or a library with no readable components fails
the build with the reason, so it never reaches the site.

The `/projects` page shows the config as it is in Git, but its two connection cards
and expected answers are written for Booking and Check-in. Update
[`projects.html`](../server/demo/projects.html) if you change those; a test compares
the expected answers with the server's.

## What this demo can read

Only sources bundled with it, all public or fictional. The paths allowed in
`guidanceUrl` and `tokensUrl` are listed in `BUNDLED_SOURCES` in
[`server/src/demo/projects.ts`](../server/src/demo/projects.ts). To add a guide, add
its HTML file to `server/demo` and its path to that list. A `https://` address is
refused: the function never requests a URL while answering, including its own. To
use private documents or packages, run the
[npm package](../server/README.md#use-your-own-design-system) in your project instead.

## How versions stay separate

- `npm run build:demo` ([`prepare.ts`](../server/src/demo/prepare.ts)) installs each
  project's libraries separately, without running their scripts. It keeps only type
  declarations, `package.json` and license files, in `dist/demo/projects/<id>`.
  Nothing is installed when a visitor asks a question.
- The server reads packages only inside that project's folder, including when one
  library re-exports from another. The build fails if a second version of a
  configured package is present.
- Versions come back with `"versionSource": "project-configured"`: the version the
  config sets, not what is installed on a developer's computer.
- If two libraries export the same name, the tools ask for a `package`. In Booking,
  both libraries export `Spinner`.
- The configured versions are exact, but their own dependencies follow the ranges
  those packages declare, so a later build can pick up newer ones.

`@fernhollow/booking-ui` is a [bundled fixture](../server/demo/fixtures/booking-ui):
original, fictional, declarations only and never looked up on npm. The license text for
Primer React is in
[`THIRD_PARTY_NOTICES.md`](../server/demo/THIRD_PARTY_NOTICES.md).
