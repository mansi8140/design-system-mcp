// End-to-end: whole-value token aliases ("{color.brand.600}") resolved by
// get_design_token across configured local files. Starts the built server
// over stdio and calls it through MCP, as Claude Code does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const referenceDoc = path.resolve(here, '../../docs/reference.md');

let dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-aliases-'));
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** Writes token files (name → JSON object) and a config listing them in order, then connects. */
async function connectWith(t, files) {
  const project = await mkdtemp(path.join(dir, 'project-'));
  for (const [name, json] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(project, name)), { recursive: true });
    await writeFile(path.join(project, name), typeof json === 'string' ? json : JSON.stringify(json));
  }
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify({ tokens: { files: Object.keys(files) } }));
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

const get = (client, name) => client.callTool({ name: 'get_design_token', arguments: { name } });

/** The first ```json block after `marker` in docs/reference.md, parsed. */
function docBlock(doc, marker) {
  const at = doc.indexOf(marker);
  assert.notEqual(at, -1, `docs/reference.md has no "${marker}"`);
  const m = /```json\n([\s\S]*?)\n```/.exec(doc.slice(at));
  return JSON.parse(m[1]);
}

test('the alias example in docs/reference.md resolves across files exactly as documented', async (t) => {
  const doc = await readFile(referenceDoc, 'utf8');
  const section = doc.slice(doc.indexOf('### Aliases'));
  const base = docBlock(section, '`tokens/base.json`:');
  const semantic = docBlock(section, '`tokens/semantic.json`:');
  const expected = docBlock(section, '`get_design_token` with `{ "name": "color.action.primary" }` returns:');

  const client = await connectWith(t, { 'tokens/base.json': base, 'tokens/semantic.json': semantic });
  const res = await get(client, 'color.action.primary');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent, expected);
  assert.deepEqual(JSON.parse(res.content[0].text), expected);

  // One hop: the intermediate alias reports its own reference.
  const brand = await get(client, 'color.brand.600');
  assert.deepEqual(brand.structuredContent, {
    name: 'color.brand.600',
    value: '#1c7ed6',
    source: 'tokens/semantic.json',
    type: 'color',
    alias: { reference: '{color.blue.600}', resolvedName: 'color.blue.600', resolvedSource: 'tokens/base.json' },
  });
});

test('a direct value keeps its existing response, with no alias field', async (t) => {
  const client = await connectWith(t, {
    'base.json': {
      color: { $type: 'color', blue: { 600: { $value: '#1c7ed6', $description: 'Blue 600' } } },
      border: { $value: '1px solid {color.blue.600}' },
    },
  });
  const res = await get(client, 'color.blue.600');
  assert.deepEqual(res.structuredContent, {
    name: 'color.blue.600',
    value: '#1c7ed6',
    source: 'base.json',
    type: 'color',
    description: 'Blue 600',
  });

  // A reference inside a longer string is not a whole-value alias: returned as written.
  const border = await get(client, 'border');
  assert.deepEqual(border.structuredContent, { name: 'border', value: '1px solid {color.blue.600}', source: 'base.json' });
});

test('an alias to a numeric zero resolves to the number 0', async (t) => {
  const client = await connectWith(t, {
    'base.json': { space: { $type: 'number', none: { $value: 0 } } },
    'semantic.json': { space: { gap: { tight: { $value: '{space.gap.flush}' }, flush: { $value: '{space.none}' } } } },
  });

  const direct = await get(client, 'space.none');
  assert.deepEqual(direct.structuredContent, { name: 'space.none', value: 0, source: 'base.json', type: 'number' });

  const res = await get(client, 'space.gap.tight');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.strictEqual(res.structuredContent.value, 0);
  assert.deepEqual(res.structuredContent, {
    name: 'space.gap.tight',
    value: 0,
    source: 'semantic.json',
    type: 'number',
    alias: { reference: '{space.gap.flush}', resolvedName: 'space.none', resolvedSource: 'base.json' },
  });
});

test('an alias to a missing token returns a tool error naming the reference', async (t) => {
  const client = await connectWith(t, {
    'base.json': { color: { blue: { 600: { $value: '#1c7ed6' } } } },
    'semantic.json': {
      color: { action: { $value: '{color.brand.600}' }, link: { $value: '{color.action}' } },
    },
  });

  const res = await get(client, 'color.action');
  assert.equal(res.isError, true);
  assert.equal(
    res.content[0].text,
    'Token "color.action" in semantic.json references {color.brand.600}, but no token is named "color.brand.600" ' +
      'in the configured sources. Use list_design_tokens to see the names.',
  );

  // Further down a chain, the error says how the broken link was reached.
  const link = await get(client, 'color.link');
  assert.equal(link.isError, true);
  assert.match(
    link.content[0].text,
    /^Token "color\.action" in semantic\.json \(reached through color\.link → color\.action\) references \{color\.brand\.600\}, but no token is named "color\.brand\.600"/,
  );
});

test('an alias cycle across files returns a tool error naming the cycle', async (t) => {
  const client = await connectWith(t, {
    'a.json': { color: { a: { $value: '{color.b}' }, self: { $value: '{color.self}' } } },
    'b.json': { color: { b: { $value: '{color.c}' }, c: { $value: '{color.a}' } } },
  });

  const res = await get(client, 'color.a');
  assert.equal(res.isError, true);
  assert.equal(
    res.content[0].text,
    'Token "color.a" has a circular alias: color.a → color.b → color.c → color.a. Change one of these $values to a literal value.',
  );

  const self = await get(client, 'color.self');
  assert.equal(self.isError, true);
  assert.match(self.content[0].text, /circular alias: color\.self → color\.self\./);

  // The cycle does not break listing.
  const list = await client.callTool({ name: 'list_design_tokens', arguments: {} });
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  assert.equal(list.structuredContent.count, 4);
});

test('an alias to a composite token reports the composite through the alias', async (t) => {
  const client = await connectWith(t, {
    'base.json': { typography: { body: { $value: { fontSize: '16px' } } }, text: { $value: '{typography.body}' } },
  });
  const res = await get(client, 'text');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /^Token "typography\.body" in base\.json \(reached through the alias \{typography\.body\}\) has a composite \$value/);
});
