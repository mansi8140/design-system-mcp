// End-to-end: get_component_props over MCP, on a public package that re-exports
// its components from a subpackage (as @fluentui/react-components re-exports
// @fluentui/react-button). Starts the built server over stdio, as Claude Code does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const PACKAGES = {
  '@fix/ui': {
    'package.json': JSON.stringify({
      name: '@fix/ui',
      version: '2.0.0',
      exports: { '.': { import: { types: './dist/index.d.ts', default: './lib/index.js' } } },
    }),
    'dist/index.d.ts': `
import { Badge } from '@fix/button';
import { Button } from '@fix/button';
import { ButtonProps } from '@fix/button';
export { Badge }
export { Button }
export { ButtonProps }
`,
  },
  '@fix/button': {
    'package.json': JSON.stringify({
      name: '@fix/button',
      version: '7.1.0',
      exports: { '.': { types: './dist/index.d.ts', default: './lib/index.js' } },
    }),
    // A second copy of the declarations, as dual packages ship: answers must cite the file actually used.
    'dist/index.d.cts': `export declare type ButtonProps = { appearance?: 'stale' };`,
    'dist/index.d.ts': `
import type * as React_2 from 'react';
import type { ForwardRefComponent, NativeProps } from '@fix/utils';

export declare type ButtonProps = NativeProps<'button'> & {
    /**
     * How much emphasis the button has.
     *
     * @default 'secondary'
     */
    appearance?: 'primary' | 'secondary';
    /** Any size name; the theme suggests these. */
    size?: 'small' | 'large' | (string & {});
    /** Can't be used. */
    disabled?: boolean;
    label: string;
};

export declare const Button: ForwardRefComponent<ButtonProps>;

declare type Tone = 'info' | 'warning';
export declare type BadgeProps = {
    tone?: Tone;
};
export declare const Badge: React_2.FC<BadgeProps>;
`,
  },
  '@fix/utils': {
    'package.json': JSON.stringify({ name: '@fix/utils', version: '7.0.0', types: './dist/index.d.ts' }),
    'dist/index.d.ts': `
import type * as React_2 from 'react';
/** Native element props, through a mapped type this reader does not evaluate. */
export declare type NativeProps<T extends keyof JSX.IntrinsicElements> = { [K in keyof JSX.IntrinsicElements[T]]?: JSX.IntrinsicElements[T][K] };
export declare type ForwardRefComponent<Props> = React_2.NamedExoticComponent<Props & React_2.RefAttributes<HTMLElement>>;
`,
  },
};

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-props-'));
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function connect(t, config) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  for (const [pkg, files] of Object.entries(PACKAGES)) {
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
      stderr: 'ignore',
    }),
  );
  t.after(() => client.close());
  return client;
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const byName = (res) => Object.fromEntries(res.structuredContent.props.map((p) => [p.name, p]));

test('get_component_props is listed with the other tools', async (t) => {
  const client = await connect(t, { library: '@fix/ui' });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), [
    'get_component_props', 'get_design_guidance', 'get_design_token', 'list_components', 'list_design_tokens', 'resolve_component',
  ]);
});

test('a re-exported Button: closed and open unions, an optional boolean, and an unverifiable prop', async (t) => {
  const client = await connect(t, { library: '@fix/ui' });
  const res = await call(client, 'get_component_props', { intent: 'Button', props: ['appearance', 'size', 'disabled', 'label', 'type'] });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  const out = res.structuredContent;

  // The public import and version, with the declaration followed into the subpackage.
  assert.equal(out.import, "import { Button } from '@fix/ui';");
  assert.equal(out.version, '2.0.0');
  assert.deepEqual(out.declaration, { file: '@fix/button/dist/index.d.ts', type: 'const Button: ForwardRefComponent<ButtonProps>' });
  assert.deepEqual(out.propsType.readFrom, [{ type: 'ButtonProps', file: '@fix/button/dist/index.d.ts' }]);
  assert.deepEqual(out.propsType.unresolved, ["NativeProps<'button'>", 'React_2.RefAttributes<HTMLElement>']);
  assert.equal(out.partial, true);

  const props = byName(res);
  assert.deepEqual(props.appearance, {
    name: 'appearance',
    status: 'declared',
    type: "'primary' | 'secondary'",
    required: false,
    choices: ['primary', 'secondary'],
    exhaustive: true,
    default: "'secondary'",
    description: 'How much emphasis the button has.',
    declaredIn: { type: 'ButtonProps', file: '@fix/button/dist/index.d.ts' },
  });
  assert.deepEqual([props.size.choices, props.size.exhaustive], [['small', 'large'], false], 'open union: (string & {}) allows any string');
  assert.deepEqual([props.disabled.type, props.disabled.required, props.disabled.choices, props.disabled.exhaustive], ['boolean', false, [true, false], true]);
  assert.equal(props.disabled.default, undefined, 'no @default documented, so none is reported');
  assert.equal(props.label.required, true);

  assert.equal(props.type.status, 'unverified');
  assert.equal(props.type.type, undefined);
  assert.match(props.type.reason, /NativeProps<'button'>/);
  assert.match(props.type.reason, /does not mean it is invalid/);
  // Apart from that disclaimer, nothing may claim the prop is rejected.
  assert.doesNotMatch(props.type.reason.replace('This does not mean it is invalid', ''), /invalid|not accepted|not supported|rejected/);
});

test('a fully read props type reports a missing prop as not declared', async (t) => {
  const client = await connect(t, { library: '@fix/ui' });
  const res = await call(client, 'get_component_props', { intent: 'badge', props: ['tone', 'type'] });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.equal(res.structuredContent.partial, false);
  assert.deepEqual(res.structuredContent.propsType.unresolved, []);
  const props = byName(res);
  assert.deepEqual([props.tone.type, props.tone.choices, props.tone.exhaustive], ['Tone', ['info', 'warning'], true]);
  assert.equal(props.type.status, 'not-declared');
});

test('a configured intent answers about the same component resolve_component reports', async (t) => {
  const client = await connect(t, {
    library: '@fix/ui',
    components: { 'primary-action': { package: '@fix/ui', export: 'Button' } },
  });
  const resolved = (await call(client, 'resolve_component', { intent: 'primary-action' })).structuredContent;
  const res = await call(client, 'get_component_props', { intent: 'primary-action' });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  for (const key of ['intent', 'component', 'package', 'version', 'import', 'source']) {
    assert.equal(res.structuredContent[key], resolved[key], key);
  }
  // Without props, every member the reader could read is listed, in declaration order.
  assert.deepEqual(res.structuredContent.props.map((p) => p.name), ['appearance', 'size', 'disabled', 'label']);
});

test('an unknown component is the same error as resolve_component', async (t) => {
  const client = await connect(t, { library: '@fix/ui' });
  const props = await call(client, 'get_component_props', { intent: 'Hidden' });
  const resolved = await call(client, 'resolve_component', { intent: 'Hidden' });
  assert.equal(props.isError, true);
  assert.equal(props.content[0].text, resolved.content[0].text);
});
