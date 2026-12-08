// End-to-end: starts the built server over stdio and calls list_components
// the same way Claude Code does.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.resolve(here, '../../examples/react');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-list-'));
after(() => rm(tmp, { recursive: true, force: true }));

async function connect(t, project) {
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

async function projectWith(config) {
  const project = await mkdtemp(path.join(tmp, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  return project;
}

test('lists mapped intents with the same result as resolve_component', async (t) => {
  const client = await connect(t, example);
  const installed = JSON.parse(
    await readFile(path.join(example, 'node_modules/@mantine/core/package.json'), 'utf8'),
  ).version;

  const res = await client.callTool({ name: 'list_components', arguments: { query: 'primary-action' } });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.count, 1);
  assert.equal(res.structuredContent.message, undefined);

  const resolved = await client.callTool({ name: 'resolve_component', arguments: { intent: 'primary-action' } });
  assert.deepEqual(res.structuredContent.components, [resolved.structuredContent]);
  assert.equal(res.structuredContent.components[0].version, installed);
  assert.equal(res.structuredContent.components[0].source, 'design-system.json');
});

test('"library": "@mantine/core" lists the components from its installed type declarations', async (t) => {
  const client = await connect(t, example);

  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  const byIntent = Object.fromEntries(res.structuredContent.components.map((c) => [c.intent, c]));
  assert.ok(res.structuredContent.count > 250, `only ${res.structuredContent.count} components`);

  // The components the example app renders, plus a few the walker must reach through aliases and re-exports.
  for (const name of ['Button', 'Container', 'Title', 'Group', 'MantineProvider', 'TextInput', 'Modal', 'MenuContextMenu']) {
    const intent = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    assert.ok(byIntent[intent], `${name} not listed as ${intent}`);
    assert.equal(byIntent[intent].import, `import { ${name} } from '@mantine/core';`);
    assert.equal(byIntent[intent].source, 'library @mantine/core');
    assert.equal(byIntent[intent].installed, true);
  }
  // Hooks, functions, constants, contexts and types are not components.
  for (const intent of ['use-mantine-theme', 'create-theme', 'default-theme', 'mantine-context', 'button-props']) {
    assert.equal(byIntent[intent], undefined, `${intent} should not be listed`);
  }
  // The inline mapping is kept alongside the discovered ones.
  assert.equal(byIntent['primary-action'].component, 'Button');

  // resolve_component accepts the component name as well as its kebab-case intent.
  for (const query of ['ActionIcon', 'action-icon']) {
    const one = await client.callTool({ name: 'resolve_component', arguments: { intent: query } });
    assert.equal(one.isError, undefined, one.content?.[0]?.text);
    assert.equal(one.structuredContent.import, "import { ActionIcon } from '@mantine/core';");
  }

  const filtered = await client.callTool({ name: 'list_components', arguments: { query: 'button' } });
  assert.ok(filtered.structuredContent.components.every((c) => /button/i.test(c.intent + c.component)));
  assert.ok(filtered.structuredContent.components.some((c) => c.intent === 'action-icon') === false);
});

test('a library that is not installed returns a message instead of components', async (t) => {
  const client = await connect(t, await projectWith({ library: '@acme/not-installed' }));
  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.count, 0);
  assert.match(res.structuredContent.message, /library @acme\/not-installed is not installed .* Run npm install @acme\/not-installed there/);
});

test('an invalid library name is rejected by config validation', async (t) => {
  const client = await connect(t, await projectWith({ library: 'https://mantine.dev' }));
  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /library must be an npm package name/);
});

test('a design-guide URL only returns an empty list and how to connect components', async (t) => {
  const url = 'https://raw.githubusercontent.com/acme/design/main/acme.design.md';
  const client = await connect(t, await projectWith({ name: 'Acme', tokens: { url } }));

  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.count, 0);
  assert.deepEqual(res.structuredContent.components, []);
  assert.ok(res.structuredContent.message.includes(url));
  assert.match(res.structuredContent.message, /"components"/);
  assert.match(res.structuredContent.message, /"catalog": \{ "url": "https:\/\/\.\.\." \}/);
  assert.match(res.structuredContent.message, /install/i);
});

test('a mapped package that is not installed stays listed with an unknown version', async (t) => {
  const client = await connect(
    t,
    await projectWith({
      components: { 'primary-action': { package: '@acme/not-installed', export: 'Button', default: true } },
    }),
  );

  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, undefined);
  const [entry] = res.structuredContent.components;
  assert.equal(entry.import, "import Button from '@acme/not-installed';");
  assert.equal(entry.installed, false);
  assert.equal(entry.version, null);
  assert.match(entry.note, /^Installed version unknown: @acme\/not-installed is not installed/);
});
