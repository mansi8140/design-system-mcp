# React example

A small React + Mantine app that the design-system server reads. See the
[repository README](../../README.md) for how to use it with the server.

## Accessibility check

You need Node.js 20.19+ or 22.12+. From the repository root, set up once:

```sh
cd examples/react
npm ci
npx playwright install chromium
```

On Linux, use `npx playwright install --with-deps chromium` to also install the
system libraries Chromium needs.

Then run the check as often as you like:

```sh
npm run test:a11y
```

The command builds the app, serves the build on `127.0.0.1:4179`, runs the tests
in headless Chromium and stops the server. Port 4179 must be free.

[`tests/a11y.spec.ts`](tests/a11y.spec.ts) checks that:

- [axe](https://github.com/dequelabs/axe-core) finds no violations on the screen,
  using its default rules.
- Pressing Tab once after the page loads moves focus to the **Primary action**
  button.

A passing run ends with `2 passed`. If axe finds a violation, the output shows
the rule's `id`, a `helpUrl` explaining it, and the affected elements.

Automated rules catch only some accessibility problems. A pass does not replace
testing by hand with a keyboard and a screen reader.
