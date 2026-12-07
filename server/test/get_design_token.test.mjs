// End-to-end: starts the built server over stdio against examples/react and
// calls get_design_token the same way Claude Code does.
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

test('color.primary returns its value and source file', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const tokens = JSON.parse(await readFile(path.join(example, 'src/tokens.json'), 'utf8'));

  const res = await client.callTool({ name: 'get_design_token', arguments: { name: 'color.primary' } });
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent.name, 'color.primary');
  assert.equal(res.structuredContent.value, tokens.color.primary.$value);
  assert.equal(res.structuredContent.source, 'src/tokens.json');
  assert.equal(res.structuredContent.type, 'color');
});

test('unknown token returns a tool error listing known tokens', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const res = await client.callTool({ name: 'get_design_token', arguments: { name: 'color.nope' } });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /No design token is named "color\.nope"\. Known tokens: color\.primary\./);
});
