// End-to-end: starts the built server over stdio and checks the
// review_figma_frame prompt the way an MCP client (Claude Code) sees it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.resolve(here, '../../examples/react');
const FRAME = 'https://www.figma.com/design/abc123/Example?node-id=1-12';

async function connect(args = ['--project', example]) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), ...args],
      stderr: 'ignore',
    }),
  );
  return client;
}

test('review_figma_frame is listed with one required figma_url argument', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const { prompts } = await client.listPrompts();
  const prompt = prompts.find((p) => p.name === 'review_figma_frame');
  assert.ok(prompt, `prompt not listed; got: ${prompts.map((p) => p.name).join(', ')}`);
  assert.deepEqual(
    prompt.arguments.map(({ name, required }) => ({ name, required })),
    [{ name: 'figma_url', required: true }],
  );
});

test('prompt includes the frame link and the project mapping and tokens', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const res = await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME } });
  assert.equal(res.messages.length, 1);
  const text = res.messages[0].content.text;
  assert.ok(text.includes(FRAME));
  assert.match(text, /Mapped component intents \(look up with resolve_component\): primary-action/);
  assert.match(text, /Design tokens \(look up with get_design_token\): color\.primary/);
  assert.match(text, /Make no edits until the developer approves/);
});

test('missing figma_url is rejected', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  await assert.rejects(client.getPrompt({ name: 'review_figma_frame', arguments: {} }));
});

test('prompt text comes from the project config, not the server', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ds-other-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    path.join(dir, 'design-system.json'),
    JSON.stringify({ components: { 'date-input': { package: '@acme/ui', export: 'DatePicker' } } }),
  );
  const client = await connect(['--project', dir]);
  t.after(() => client.close());

  const text = (await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME } }))
    .messages[0].content.text;
  assert.match(text, /intents \(look up with resolve_component\): date-input\n/);
  assert.match(text, /tokens \(look up with get_design_token\): \(none configured\)/);
  assert.doesNotMatch(text, /mantine|primary-action|color\.primary/i);
});
