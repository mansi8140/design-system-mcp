// End-to-end: "library" configs, discovered from an installed package's type
// declarations and from a Storybook served over a real HTTPS URL. Starts the
// built server over stdio and calls list_components / resolve_component
// through MCP, the same way Claude Code does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * A package whose declarations use the forms bundlers emit (as @primer/react
 * does): default imports renamed in one export list, `export { _default as
 * default }`, `typeof X`, the library's own aliases and generic wrappers.
 */
const ACME_UI = {
  'package.json': JSON.stringify({
    name: '@acme/ui',
    version: '2.3.4',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
  }),
  'dist/types.d.ts': `
type ForwardRefComponent<E, P> = React.ForwardRefExoticComponent<P & { as?: E }>;
type WithSlotMarker<T> = T & { __slot: symbol };
export type { ForwardRefComponent, WithSlotMarker };
`,
  'dist/TextInput.d.ts': `
import { ForwardRefComponent } from "./types.js";
type TextInputProps = { value?: string };
declare const _default: ForwardRefComponent<"input", TextInputProps> & { displayName: string };
export { TextInputProps, _default as default };
`,
  'dist/Checkbox.d.ts': `
import React from "react";
import { WithSlotMarker } from "./types.js";
declare const Checkbox: React.ForwardRefExoticComponent<{ checked?: boolean }>;
declare const _default: WithSlotMarker<typeof Checkbox>;
export { _default as default };
`,
  'dist/Breadcrumbs.d.ts': `
/** The trail of pages. */
declare function Breadcrumbs({ children }: { children?: React.ReactNode }): React.JSX.Element;
declare const _default: typeof Breadcrumbs & { Item: unknown };
export default _default;
`,
  'dist/Panel.d.ts': `
export declare function Panel(props: { open: boolean }): import("react").ReactElement<unknown, string | import("react").JSXElementConstructor<any>>;
`,
  'dist/SelectPanel.d.ts': `
import { Panel } from "./Panel.js";
declare const SelectPanel: typeof Panel & { displayName: string };
export { SelectPanel };
`,
  'dist/hooks.d.ts': `
export declare function useTheme(): { dark: boolean };
export declare const ThemeContext: React.Context<{ dark: boolean }>;
export declare const DEFAULT_THEME: { dark: boolean };
export declare enum FocusKeys { Tab = 1 }
export declare const Sizes: { small: string };
`,
  'dist/index.d.ts': `
import _default from "./TextInput.js";
import _default$1 from "./Checkbox.js";
import _default$2, { BreadcrumbsProps } from "./Breadcrumbs.js";
import { SelectPanel } from "./SelectPanel.js";
import { useTheme, ThemeContext, DEFAULT_THEME, FocusKeys, Sizes } from "./hooks.js";
export { _default as TextInput, type BreadcrumbsProps, _default$1 as Checkbox, _default$2 as Breadcrumbs, SelectPanel,
  useTheme, ThemeContext, DEFAULT_THEME, FocusKeys, Sizes };
`,
};

/**
 * A wrapper package that re-exports components from another package, the way
 * @fluentui/react-components re-exports @fluentui/react-button: each name is
 * imported from the subpackage, then exported on its own line, some renamed.
 * Components are typed through an alias imported from a third package, and
 * declaration bundlers' `React_2` namespace name is used.
 */
const WRAP_PACKAGES = {
  '@wrap/ui': {
    'package.json': JSON.stringify({
      name: '@wrap/ui',
      version: '1.0.0',
      exports: { '.': { import: { types: './dist/index.d.ts', default: './lib/index.js' } } },
    }),
    'dist/index.d.ts': `
import { Button } from '@wrap/button';
import { ButtonProps } from '@wrap/button';
import { Image as Image_2 } from '@wrap/button';
import { Presence } from '@wrap/button';
import { buttonClassNames } from '@wrap/button';
import { useButton } from '@wrap/button';
export { Button }
export { ButtonProps }
export { Image_2 as Image }
export { Presence }
export { buttonClassNames }
export { useButton }
export * from '@wrap/button/legacy';
`,
  },
  '@wrap/button': {
    'package.json': JSON.stringify({
      name: '@wrap/button',
      version: '9.9.9',
      exports: {
        '.': { types: './dist/index.d.ts', default: './lib/index.js' },
        './legacy': { types: './dist/legacy.d.ts', default: './lib/legacy.js' },
      },
    }),
    'dist/index.d.ts': `
import type { ForwardRefComponent } from '@wrap/utils';
import type * as React_2 from 'react';
export declare type ButtonProps = { appearance?: 'primary' | 'secondary' };
export declare const Button: ForwardRefComponent<ButtonProps>;
export declare const Image: ForwardRefComponent<{ src?: string }>;
/** Exported here but not by @wrap/ui: must not be listed. */
export declare const Hidden: ForwardRefComponent<{}>;
export declare class Presence extends React_2.Component<{ visible: boolean }> {}
export declare const buttonClassNames: { root: string };
export declare function useButton(props: ButtonProps): { root: unknown };
`,
    'dist/legacy.d.ts': `
import type { ForwardRefComponent } from '@wrap/utils';
export declare const LegacyButton: ForwardRefComponent<{}>;
declare const _default: ForwardRefComponent<{}>;
export default _default;
/** A cycle back into the wrapper: must not hang or duplicate. */
export * from '@wrap/ui';
`,
  },
  '@wrap/utils': {
    'package.json': JSON.stringify({ name: '@wrap/utils', version: '9.0.0', types: './dist/index.d.ts' }),
    'dist/index.d.ts': `
import type * as React_2 from 'react';
export declare type ForwardRefComponent<Props> = React_2.NamedExoticComponent<Props & React_2.RefAttributes<unknown>>;
`,
  },
};

const STORYBOOK_V7 = {
  v: 5,
  entries: {
    'components-textinput--docs': { id: 'components-textinput--docs', title: 'Components/TextInput', name: 'Docs', type: 'docs', importPath: './src/TextInput/TextInput.mdx' },
    'components-textinput--default': { id: 'components-textinput--default', title: 'Components/TextInput', name: 'Default', type: 'story', importPath: './src/TextInput/TextInput.stories.tsx', componentPath: './src/TextInput/TextInput.tsx' },
    'components-textinput-features--with-icon': { id: 'components-textinput-features--with-icon', title: 'Components/TextInput/Features', name: 'With icon', type: 'story', importPath: './src/TextInput/TextInput.features.stories.tsx', componentPath: './src/TextInput/TextInput.tsx' },
    'components-checkbox--default': { id: 'components-checkbox--default', title: 'Components/Checkbox', name: 'Default', type: 'story', importPath: './src/Checkbox/Checkbox.stories.tsx', componentPath: './src/Checkbox/index.ts' },
    'components-datepicker--default': { id: 'components-datepicker--default', title: 'Components/DatePicker/Playground', name: 'Default', type: 'story', importPath: './src/DatePicker/DatePicker.stories.tsx' },
    'hooks-usetheme--default': { id: 'hooks-usetheme--default', title: 'Hooks/useTheme', name: 'Default', type: 'story', importPath: './src/hooks/useTheme.stories.tsx' },
    'getting-started--docs': { id: 'getting-started--docs', title: 'Getting Started', name: 'Docs', type: 'docs', importPath: './docs/GettingStarted.mdx' },
  },
};

const STORYBOOK_V6 = {
  v: 3,
  stories: {
    'components-button--primary': { id: 'components-button--primary', title: 'Components/Button', name: 'Primary', importPath: './src/Button.stories.tsx' },
  },
};

const ROUTES = {
  '/storybook/index.json': ['application/json', JSON.stringify(STORYBOOK_V7)],
  '/legacy-sb/stories.json': ['application/json', JSON.stringify(STORYBOOK_V6)],
  '/marketing/index.json': ['text/html; charset=utf-8', '<!DOCTYPE html><html><body>Acme UI</body></html>'],
};

let dir;
let server;
let base;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-library-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const route = ROUTES[new URL(req.url, 'https://x').pathname];
    if (!route) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    res.writeHead(200, { 'content-type': route[0] }).end(route[1]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});

after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** A company project with this config, and @acme/ui (or the given packages) installed if asked. */
async function connectWith(t, config, { installAcme = false, packages = {} } = {}) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  const install = installAcme ? { '@acme/ui': ACME_UI, ...packages } : packages;
  for (const [pkg, files] of Object.entries(install)) {
    for (const [file, text] of Object.entries(files)) {
      const full = path.join(project, 'node_modules', pkg, file);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, text);
    }
  }
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), '--project', project],
      // Trust the test's self-signed certificate; the server still requires HTTPS.
      env: { NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
      stderr: 'ignore',
    }),
  );
  t.after(() => client.close());
  return { client, project };
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });

test('bundled declarations: default imports, typeof, own aliases and wrappers are followed', async (t) => {
  const { client } = await connectWith(t, { library: '@acme/ui' }, { installAcme: true });

  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(
    res.structuredContent.components.map((c) => [c.intent, c.component, c.version]),
    [
      ['breadcrumbs', 'Breadcrumbs', '2.3.4'],
      ['checkbox', 'Checkbox', '2.3.4'],
      ['select-panel', 'SelectPanel', '2.3.4'],
      ['text-input', 'TextInput', '2.3.4'],
    ],
    'hooks, contexts, constants, enums and plain objects must not be listed',
  );
  assert.equal(res.structuredContent.components[3].import, "import { TextInput } from '@acme/ui';");
  assert.equal(res.structuredContent.components[3].source, 'library @acme/ui');
});

test('re-exports from other installed packages are followed and keep the public import path', async (t) => {
  // Only "library": no inline mapping can stand in for discovery.
  const { client } = await connectWith(t, { library: '@wrap/ui' }, { packages: WRAP_PACKAGES });

  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(
    res.structuredContent.components.map((c) => [c.intent, c.component, c.package, c.version]),
    [
      ['button', 'Button', '@wrap/ui', '1.0.0'],
      ['image', 'Image', '@wrap/ui', '1.0.0'],
      ['legacy-button', 'LegacyButton', '@wrap/ui', '1.0.0'],
      ['presence', 'Presence', '@wrap/ui', '1.0.0'],
    ],
    'types, hooks, class-name maps, the subpackage\'s own extra exports and `export *` defaults must not be listed',
  );

  const one = await call(client, 'resolve_component', { intent: 'Button' });
  assert.equal(one.isError, undefined, one.content?.[0]?.text);
  assert.equal(one.structuredContent.import, "import { Button } from '@wrap/ui';");
  assert.equal(one.structuredContent.version, '1.0.0', 'the version of the public package, not the subpackage');

  const missing = await call(client, 'resolve_component', { intent: 'Hidden' });
  assert.equal(missing.isError, true);
});

test('an inline mapping still resolves alongside a re-exporting library', async (t) => {
  const { client } = await connectWith(
    t,
    { library: '@wrap/ui', components: { 'primary-action': { package: '@wrap/ui', export: 'Button' } } },
    { packages: WRAP_PACKAGES },
  );
  const mapped = await call(client, 'resolve_component', { intent: 'primary-action' });
  assert.equal(mapped.isError, undefined, mapped.content?.[0]?.text);
  assert.equal(mapped.structuredContent.import, "import { Button } from '@wrap/ui';");
  assert.equal(mapped.structuredContent.version, '1.0.0');
  const discovered = await call(client, 'resolve_component', { intent: 'button' });
  assert.equal(discovered.structuredContent.source, 'library @wrap/ui');
});

test('a Storybook adds docs links to the installed package\'s components', async (t) => {
  const storybook = `${base}/storybook/?path=/docs/components-textinput--docs`; // a link copied from the browser
  const { client } = await connectWith(t, { library: { package: '@acme/ui', storybook } }, { installAcme: true });

  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  const byIntent = Object.fromEntries(res.structuredContent.components.map((c) => [c.intent, c]));
  // The installed package decides what is listed; DatePicker (Storybook only) is not importable from it.
  assert.deepEqual(Object.keys(byIntent), ['breadcrumbs', 'checkbox', 'select-panel', 'text-input']);
  assert.equal(byIntent['text-input'].docs, `${base}/storybook/?path=/docs/components-textinput--docs`);
  assert.equal(byIntent.checkbox.docs, `${base}/storybook/?path=/story/components-checkbox--default`);
  assert.equal(byIntent.breadcrumbs.docs, undefined);
  assert.equal(byIntent['text-input'].installed, true);

  const one = await call(client, 'resolve_component', { intent: 'TextInput' });
  assert.deepEqual(one.structuredContent, byIntent['text-input']);
});

test('without the package installed, Storybook components are listed with an unknown version', async (t) => {
  const { client, project } = await connectWith(t, { library: { package: '@acme/ui', storybook: `${base}/storybook/` } });

  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.match(res.structuredContent.message, /@acme\/ui is not installed .* listed from its Storybook with unknown versions/);
  assert.deepEqual(
    res.structuredContent.components.map((c) => [c.intent, c.installed, c.version]),
    [
      ['checkbox', false, null],
      ['date-picker', false, null],
      ['text-input', false, null],
    ],
  );
  const textInput = res.structuredContent.components[2];
  assert.equal(textInput.source, `storybook ${base}/storybook/`);
  assert.equal(textInput.import, "import { TextInput } from '@acme/ui';");
  assert.match(textInput.note, new RegExp(`^Installed version unknown: @acme/ui is not installed in ${project}`));
});

test('a Storybook 6 site (stories.json) is read when index.json is missing', async (t) => {
  const { client } = await connectWith(t, { library: { package: '@legacy/ui', storybook: `${base}/legacy-sb/` } });
  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent.components.map((c) => c.component), ['Button']);
  assert.equal(res.structuredContent.components[0].docs, `${base}/legacy-sb/?path=/story/components-button--primary`);
});

test('a Storybook link that serves an HTML page is reported, and the package is still listed', async (t) => {
  const { client } = await connectWith(
    t,
    { library: { package: '@acme/ui', storybook: `${base}/marketing/` } },
    { installAcme: true },
  );
  const res = await call(client, 'list_components');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.equal(res.structuredContent.count, 4);
  assert.match(res.structuredContent.message, /returned an HTML page .* Set library\.storybook to the address of the raw file/);
});

test('a Storybook URL in place of a package name is rejected with the accepted forms', async (t) => {
  const { client } = await connectWith(t, { library: 'https://primer.style/react/storybook' });
  const res = await call(client, 'list_components');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /"package": "@primer\/react", "storybook": "https:\/\/primer\.style\/react\/storybook"/);
});
