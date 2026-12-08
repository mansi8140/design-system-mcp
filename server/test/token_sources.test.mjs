// End-to-end: a company that configures only a token source (no React app,
// no component mapping), served from a real HTTPS URL. Starts the built server
// over stdio and calls list_design_tokens / get_design_token through MCP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.resolve(here, '../../examples/react');

const TOKENS = {
  color: {
    $type: 'color',
    brand: {
      primary: { $value: '#3a7d44', $description: 'Acme green' },
      secondary: { $value: '#ffb81c' },
    },
  },
  space: { $type: 'dimension', md: { $value: '16px' } },
};

const ROUTES = {
  '/tokens.json': ['application/json', JSON.stringify(TOKENS)],
  // Raw file hosts (GitHub raw, S3) often serve JSON as text/plain.
  '/raw/tokens.json': ['text/plain; charset=utf-8', JSON.stringify(TOKENS)],
  '/docs/tokens': ['text/html; charset=utf-8', '<!DOCTYPE html><html><body><h1>Acme tokens</h1></body></html>'],
  '/tokens.yaml': ['application/yaml', 'color:\n  primary: "#3a7d44"\n'],
  '/legacy.json': ['application/json', JSON.stringify({ color: { primary: { value: '#3a7d44' } } })],
  '/guides/tealwave': ['text/markdown; charset=utf-8', null], // filled with OTHER_GUIDE below
};

// The example app's guide, served the way raw file hosts (e.g. raw.githubusercontent.com) serve .md files.
const GUIDE_PATH = '/example-org/design/main/example.design.md';

let dir;
let guide;
let server;
let base;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-tokens-'));
  guide = await readFile(path.join(example, 'example.design.md'), 'utf8');
  ROUTES[GUIDE_PATH] = ['text/plain; charset=utf-8', guide];
  ROUTES['/guides/tealwave'][1] = OTHER_GUIDE;
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });

  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const route = ROUTES[req.url];
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': route[0] }).end(route[1]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});

after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** Writes a token-only config (no components, no package.json) and connects to the server. */
async function connectWith(t, config, files = {}) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(project, name), text);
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
  return client;
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });

test('list_design_tokens lists names and types from an HTTPS URL', async (t) => {
  const url = `${base}/tokens.json`;
  const client = await connectWith(t, { tokens: { url } });

  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent, {
    sources: [url],
    count: 3,
    tokens: [
      { name: 'color.brand.primary', type: 'color' },
      { name: 'color.brand.secondary', type: 'color' },
      { name: 'space.md', type: 'dimension' },
    ],
  });

  const colors = await call(client, 'list_design_tokens', { prefix: 'color' });
  assert.deepEqual(colors.structuredContent.tokens.map((x) => x.name), ['color.brand.primary', 'color.brand.secondary']);
});

test('get_design_token returns a URL token value with the URL as its source', async (t) => {
  const url = `${base}/tokens.json`;
  const client = await connectWith(t, { tokens: { url } });

  const res = await call(client, 'get_design_token', { name: 'color.brand.primary' });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent, {
    name: 'color.brand.primary',
    value: '#3a7d44',
    source: url,
    type: 'color',
    description: 'Acme green',
  });
});

test('JSON served as text/plain (raw file hosts) is accepted', async (t) => {
  const client = await connectWith(t, { tokens: { url: `${base}/raw/tokens.json` } });
  const res = await call(client, 'get_design_token', { name: 'space.md' });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.equal(res.structuredContent.value, '16px');
});

test('a token-only config needs no component mapping', async (t) => {
  const client = await connectWith(t, { tokens: { url: `${base}/tokens.json` } });
  const res = await call(client, 'resolve_component', { intent: 'primary-action' });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /No component is mapped to "primary-action"\. Known intents: \(none\)/);
});

test('an HTML documentation page is rejected with a clear error', async (t) => {
  const url = `${base}/docs/tokens`;
  const client = await connectWith(t, { tokens: { url } });
  for (const [tool, args] of [['list_design_tokens', {}], ['get_design_token', { name: 'color.brand.primary' }]]) {
    const res = await call(client, tool, args);
    assert.equal(res.isError, true, tool);
    assert.equal(
      res.content[0].text,
      `${url} returned an HTML page (Content-Type: text/html; charset=utf-8), not design-token JSON or a Markdown design guide. ` +
        'It looks like a documentation or login page. Set tokens.url to the address of the raw file.',
    );
  }
});

test('a non-JSON format is rejected as unsupported', async (t) => {
  const url = `${base}/tokens.yaml`;
  const client = await connectWith(t, { tokens: { url } });
  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, true);
  assert.equal(
    res.content[0].text,
    `${url} returned Content-Type application/yaml, which is not a supported token format. ` +
      'tokens.url must return W3C design-token JSON or a Markdown design guide (.md).',
  );
});

test('JSON without $value tokens is rejected as unsupported', async (t) => {
  const url = `${base}/legacy.json`;
  const client = await connectWith(t, { tokens: { url } });
  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /is not in a supported token format: it defines no tokens\. It uses "value" keys/);
});

test('an HTTP error status is reported', async (t) => {
  const client = await connectWith(t, { tokens: { url: `${base}/nope.json` } });
  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HTTP 404/);
});

test('a non-HTTPS token URL is rejected by config validation', async (t) => {
  const client = await connectWith(t, { tokens: { url: 'http://tokens.example.com/tokens.json' } });
  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /tokens\.url must be an absolute https:\/\/ URL/);
});

test('local token files still work through list_design_tokens', async () => {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), '--project', example],
      stderr: 'ignore',
    }),
  );
  try {
    const res = await call(client, 'list_design_tokens');
    assert.equal(res.isError, undefined, res.content?.[0]?.text);
    assert.deepEqual(res.structuredContent.sources, ['src/tokens.json', 'example.design.md']);
    assert.deepEqual(res.structuredContent.tokens[0], { name: 'color.primary', type: 'color' });
  } finally {
    await client.close();
  }
});

// A second guide in the same format, different brand and names: the parser must
// not depend on anything specific to the example guide.
const OTHER_GUIDE = `---
version: alpha
name: "Tealwave"
description: >-
  A teal brand.
colors:
  brand-teal: "#00796b"
  text: "#1a1a1a"
rounded:
  card: "6px"
spacing:
  gutter: "20px"
typography:
  body:
    fontFamily: "Inter, sans-serif"
    fontSize: 16px
    fontWeight: 400
components:
  button:
    backgroundColor: "{colors.brand-teal}"
---

## Colors

- **Tealwave Teal** (\`{colors.brand-teal}\` - #00796b): the action color.
`;

test('another Markdown guide in the same format is read with its own names', async (t) => {
  const client = await connectWith(t, { tokens: { files: ['tealwave.design.md'] } }, { 'tealwave.design.md': OTHER_GUIDE });

  const list = await call(client, 'list_design_tokens');
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  assert.deepEqual(list.structuredContent, {
    sources: ['tealwave.design.md'],
    count: 5,
    tokens: [
      { name: 'colors.brand-teal', type: 'color' },
      { name: 'colors.text', type: 'color' },
      { name: 'rounded.card', type: 'dimension' },
      { name: 'spacing.gutter', type: 'dimension' },
      { name: 'typography.body', type: 'typography' },
    ],
  });

  const res = await call(client, 'get_design_token', { name: 'colors.brand-teal' });
  assert.deepEqual(res.structuredContent, {
    name: 'colors.brand-teal',
    value: '#00796b',
    source: 'tealwave.design.md',
    type: 'color',
    description: 'Tealwave Teal: the action color.',
  });

  const composite = await call(client, 'get_design_token', { name: 'typography.body' });
  assert.equal(composite.isError, true);
  assert.match(composite.content[0].text, /composite \$value/);
});

test('a Markdown file without token front matter is rejected as unsupported', async (t) => {
  const client = await connectWith(t, { tokens: { files: ['notes.md', 'meta.md'] } }, {
    'notes.md': '# Brand notes\n\nPrimary is #2b6cb0.\n',
    'meta.md': '---\nname: "Only metadata"\n---\n# Hi\n',
  });
  const res = await call(client, 'list_design_tokens');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /^notes\.md is not in a supported design-guide format: it has no YAML front matter/);

  const meta = await connectWith(t, { tokens: { files: ['meta.md'] } }, { 'meta.md': '---\nname: "Only metadata"\n---\n# Hi\n' });
  const res2 = await call(meta, 'list_design_tokens');
  assert.equal(res2.isError, true);
  assert.match(res2.content[0].text, /meta\.md is not in a supported design-guide format: its front matter defines none of colors, typography, rounded, spacing/);
});

test('acceptance: only a raw guide URL is configured; every token group comes from that URL', async (t) => {
  const url = `${base}${GUIDE_PATH}`;
  const client = await connectWith(t, { tokens: { url } });

  // Expected value comes from the guide's own front matter, not a copy in the test.
  const primary = /^colors:\n(?:  .*\n)*?  primary: "(#[0-9a-f]{6})"$/m.exec(guide)[1];
  const res = await call(client, 'get_design_token', { name: 'colors.primary' });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent, {
    name: 'colors.primary',
    value: primary,
    source: url,
    type: 'color',
    description: 'Primary: the color of primary buttons, links and focus outlines.',
  });

  // All four token groups, each with its type; front-matter keys such as components are not tokens.
  const list = await call(client, 'list_design_tokens');
  assert.deepEqual(list.structuredContent.sources, [url]);
  const types = Object.fromEntries(list.structuredContent.tokens.map((x) => [x.name, x.type]));
  assert.deepEqual(
    Object.keys(types).filter((n) => !n.startsWith('colors.')),
    ['rounded.md', 'rounded.sm', 'spacing.lg', 'spacing.md', 'spacing.sm', 'typography.body', 'typography.heading'],
  );
  assert.equal(types['rounded.sm'], 'dimension');
  assert.equal(types['spacing.md'], 'dimension');
  assert.equal(types['typography.heading'], 'typography');
  assert.ok(!Object.keys(types).some((n) => n.startsWith('components.') || n.startsWith('name')));
  const radius = await call(client, 'get_design_token', { name: 'rounded.sm' });
  assert.deepEqual([radius.structuredContent.value, radius.structuredContent.source], ['4px', url]);

  // Same tokens as reading the guide from disk: the URL just hands the text to the same parser.
  const local = await connectWith(t, { tokens: { files: ['example.design.md'] } }, { 'example.design.md': guide });
  const localList = await call(local, 'list_design_tokens');
  assert.deepEqual(localList.structuredContent.tokens, list.structuredContent.tokens);
  assert.deepEqual(localList.structuredContent.sources, ['example.design.md']);
});

test('a guide served as text/markdown is parsed even without a .md path', async (t) => {
  const url = `${base}/guides/tealwave`;
  const client = await connectWith(t, { tokens: { url } });
  const res = await call(client, 'get_design_token', { name: 'colors.brand-teal' });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.equal(res.structuredContent.value, '#00796b');
  assert.equal(res.structuredContent.source, url);
});
