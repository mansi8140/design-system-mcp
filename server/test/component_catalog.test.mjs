// End-to-end: component mappings loaded from a catalog served over a real
// HTTPS URL. Starts the built server over stdio and calls list_components and
// resolve_component through MCP, the same way Claude Code does.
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

const CATALOG = {
  name: 'Acme UI',
  components: {
    'primary-action': { package: '@acme/ui', export: 'Button', description: 'Main call to action.' },
    'data-chart': { package: '@acme/charts', export: 'Chart', default: true },
  },
};

const ROUTES = {
  '/catalog.json': ['application/json', JSON.stringify(CATALOG)],
  '/raw/catalog.json': ['text/plain; charset=utf-8', JSON.stringify(CATALOG)],
  '/docs/components': ['text/html; charset=utf-8', '<!DOCTYPE html><html><body>Acme UI docs</body></html>'],
  '/no-components.json': ['application/json', JSON.stringify({ name: 'Acme UI' })],
};

let dir;
let server;
let base;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-catalog-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const route = ROUTES[req.url];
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

/** A company project with this config and these packages installed (name → version). */
async function connectWith(t, config, installed = {}) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  for (const [name, version] of Object.entries(installed)) {
    const pkgDir = path.join(project, 'node_modules', name);
    await mkdir(pkgDir, { recursive: true });
    await writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }));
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

test('the smallest config, only catalog.url, lists and resolves components from the URL', async (t) => {
  const url = `${base}/catalog.json`;
  const { client } = await connectWith(t, { catalog: { url } }, { '@acme/ui': '4.2.0', '@acme/charts': '1.0.3' });

  const list = await call(client, 'list_components');
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  assert.deepEqual(list.structuredContent, {
    count: 2,
    components: [
      {
        intent: 'data-chart', component: 'Chart', package: '@acme/charts',
        import: "import Chart from '@acme/charts';", source: url, installed: true, version: '1.0.3',
      },
      {
        intent: 'primary-action', component: 'Button', package: '@acme/ui',
        import: "import { Button } from '@acme/ui';", source: url, description: 'Main call to action.',
        installed: true, version: '4.2.0',
      },
    ],
  });

  // resolve_component reads the same catalog and returns the same entry.
  const one = await call(client, 'resolve_component', { intent: 'primary-action' });
  assert.equal(one.isError, undefined, one.content?.[0]?.text);
  assert.deepEqual(one.structuredContent, list.structuredContent.components[1]);
});

test('a catalog component whose package is not installed stays listed with an unknown version', async (t) => {
  const url = `${base}/catalog.json`;
  // @acme/ui is installed; @acme/charts is declared in the catalog but not installed.
  const { client, project } = await connectWith(t, { catalog: { url } }, { '@acme/ui': '4.2.0' });

  const list = await call(client, 'list_components');
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  assert.equal(list.structuredContent.count, 2);
  const [chart, button] = list.structuredContent.components;

  assert.equal(chart.intent, 'data-chart');
  assert.equal(chart.import, "import Chart from '@acme/charts';");
  assert.equal(chart.source, url);
  assert.equal(chart.installed, false);
  assert.equal(chart.version, null);
  assert.equal(
    chart.note,
    `Installed version unknown: @acme/charts is not installed in ${project}. ` +
      'Run npm install @acme/charts there before using this component.',
  );

  // The rest of the catalog is unaffected.
  assert.equal(button.installed, true);
  assert.equal(button.version, '4.2.0');

  // resolve_component cannot give a version, so it says so as a tool error.
  const one = await call(client, 'resolve_component', { intent: 'data-chart' });
  assert.equal(one.isError, true);
  assert.match(one.content[0].text, /@acme\/charts, but that package is not installed .* installed version is unknown/);
});

test('inline components are kept alongside the catalog and override it per intent', async (t) => {
  const url = `${base}/raw/catalog.json`; // JSON served as text/plain, as raw file hosts do
  const { client } = await connectWith(
    t,
    {
      catalog: { url },
      components: {
        'primary-action': { package: '@mantine/core', export: 'Button' },
        'page-title': { package: '@mantine/core', export: 'Title' },
      },
    },
    { '@acme/ui': '4.2.0', '@acme/charts': '1.0.3', '@mantine/core': '9.9.0' },
  );

  const list = await call(client, 'list_components');
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  const byIntent = Object.fromEntries(list.structuredContent.components.map((c) => [c.intent, c]));
  assert.deepEqual(Object.keys(byIntent), ['data-chart', 'page-title', 'primary-action']);
  assert.equal(byIntent['data-chart'].source, url);
  assert.equal(byIntent['page-title'].source, 'design-system.json');
  assert.equal(byIntent['primary-action'].package, '@mantine/core');
  assert.equal(byIntent['primary-action'].source, 'design-system.json');

  const one = await call(client, 'resolve_component', { intent: 'primary-action' });
  assert.equal(one.structuredContent.import, "import { Button } from '@mantine/core';");
});

test('a catalog URL that serves an HTML page is rejected with a clear error', async (t) => {
  const { client } = await connectWith(t, { catalog: { url: `${base}/docs/components` } });
  for (const [name, args] of [['list_components', {}], ['resolve_component', { intent: 'primary-action' }]]) {
    const res = await call(client, name, args);
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /returned an HTML page .* Set catalog\.url to the address of the raw file/);
  }
});

test('a catalog without a "components" map is rejected', async (t) => {
  const { client } = await connectWith(t, { catalog: { url: `${base}/no-components.json` } });
  const res = await call(client, 'list_components');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not a valid component catalog.*"components" map/s);
});

test('a non-HTTPS catalog URL is rejected by config validation', async (t) => {
  const { client } = await connectWith(t, { catalog: { url: 'http://example.com/catalog.json' } });
  const res = await call(client, 'list_components');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /catalog\.url must be an absolute https:\/\/ URL/);
});
