// End-to-end: starts the built server over stdio against examples/react and
// calls resolve_component the same way Claude Code does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.resolve(here, '../../examples/react');

async function connect() {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), '--project', example],
      stderr: 'ignore',
    }),
  );
  return client;
}

test('primary-action resolves to Mantine Button with the installed version', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const installed = JSON.parse(
    await readFile(path.join(example, 'node_modules/@mantine/core/package.json'), 'utf8'),
  ).version;

  const res = await client.callTool({ name: 'resolve_component', arguments: { intent: 'primary-action' } });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.import, "import { Button } from '@mantine/core';");
  assert.equal(res.structuredContent.version, installed);
  assert.equal(res.structuredContent.package, '@mantine/core');
});

test('unknown intent returns a tool error listing known intents', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const res = await client.callTool({ name: 'resolve_component', arguments: { intent: 'nope' } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /No component is mapped to "nope"\. Known intents: accordion, .*, and \d+ more \(see list_components\)/);
});
