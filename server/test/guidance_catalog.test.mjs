// End-to-end: two independent consumers, each with its own folder, .mcp.json and
// server process, share one guidance catalog through --guidance-url.
//
// What simulates separate machines: each consumer has only its own folder, and
// the HTTPS catalog URL is the only thing both are given. What does not: both
// processes run on this computer from the same server build, and the catalog and
// pages come from a local HTTPS server with a self-signed certificate that the
// processes are told to trust. All company names and pages are fictional.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const serverPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js');
const page = (rule) => `<main><h1>Button</h1><h2>Placement</h2><p>${rule}</p></main>`;

let dir;
let server;
let base;
let requests = [];
/** Path → [content type, body]. Tests edit '/guidance.json' the way the hosting team would. */
const routes = new Map([
  ['/web/button', ['text/html', page('Confirm goes at the bottom right of the web form.')]],
  ['/ios/button', ['text/html', page('Confirm goes at the top right of the iOS bar.')]],
  ['/android/button', ['text/html', page('Confirm floats at the bottom of the Android screen.')]],
  ['/docs', ['text/html', '<!doctype html><h1>Larkspur design documentation</h1>']],
  ['/broken.json', ['application/json', '{ "guidance": [ { "component": "button", ']],
  ['/no-list.json', ['application/json', '{ "components": {} }']],
  ['/http-page.json', ['application/json', '{"guidance":[{"component":"button","platform":"web","url":"http://docs.example.com/button"}]}']],
]);

const entry = (platform) => ({ component: 'button', platform, url: `${base}/${platform}/button` });
const publish = (...platforms) =>
  routes.set('/guidance.json', ['application/json', JSON.stringify({ name: 'Larkspur', guidance: platforms.map(entry) })]);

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
    requests.push(req.url);
    const route = routes.get(req.url);
    res.writeHead(route ? 200 : 404, { 'content-type': route?.[0] ?? 'text/plain' }).end(route?.[1] ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});

beforeEach(() => {
  publish('web', 'ios');
  requests = [];
});

after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** Creates a consumer's folder, then starts the server from it as its own .mcp.json says. */
async function startConsumer(t, name, { flags = ['--guidance-url', `${base}/guidance.json`], files = {} } = {}) {
  const folder = path.join(await mkdtemp(path.join(dir, 'machine-')), name);
  const mcp = { mcpServers: { 'design-system': { type: 'stdio', command: process.execPath, args: [serverPath, '--project', '.', ...flags] } } };
  for (const [file, content] of Object.entries({ '.mcp.json': mcp, ...files })) {
    await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
    await writeFile(path.join(folder, file), typeof content === 'string' ? content : JSON.stringify(content));
  }
  const { command, args } = JSON.parse(await readFile(path.join(folder, '.mcp.json'), 'utf8')).mcpServers['design-system'];
  const transport = new StdioClientTransport({
    command,
    args,
    cwd: folder,
    env: { NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
    stderr: 'ignore',
  });
  const client = new Client({ name, version: '0.0.0' });
  await client.connect(transport);
  t.after(() => client.close());
  return {
    pid: transport.pid,
    call: (tool, args = {}) => client.callTool({ name: tool, arguments: args }),
    guidance: (platform) => client.callTool({ name: 'get_design_guidance', arguments: { component: 'button', platform, query: 'confirm' } }),
  };
}

test('two consumers share one catalog URL, and see a page added at the source on their next call', async (t) => {
  // Neither consumer has any config file.
  const web = await startConsumer(t, 'web-app');
  const ios = await startConsumer(t, 'ios-app');
  assert.notEqual(web.pid, ios.pid);

  for (const consumer of [web, ios]) {
    for (const [platform, rule] of [['web', /bottom right of the web form/], ['ios', /top right of the iOS bar/]]) {
      const res = await consumer.guidance(platform);
      assert.equal(res.isError, undefined, res.content?.[0]?.text);
      assert.equal(res.structuredContent.count, 1);
      assert.equal(res.structuredContent.sections[0].heading, 'Placement');
      assert.match(res.structuredContent.sections[0].excerpt, rule);
      assert.equal(res.structuredContent.sections[0].source, `${base}/${platform}/button`);
    }
    const android = await consumer.guidance('android');
    assert.equal(android.isError, true);
    assert.match(android.content[0].text, /"android" in https:\/\/localhost:\d+\/guidance\.json\. Available platforms for this component: web, ios\./);
  }

  publish('web', 'ios', 'android'); // the only change; both processes keep running

  for (const consumer of [web, ios]) {
    const res = await consumer.guidance('android');
    assert.equal(res.isError, undefined, res.content?.[0]?.text);
    assert.match(res.structuredContent.sections[0].excerpt, /bottom of the Android screen/);
    assert.equal(res.structuredContent.sections[0].source, `${base}/android/button`);
  }
});

test('--guidance-url leaves libraries and tokens local to each consumer', async (t) => {
  const files = (color, version) => ({
    'design-system.json': { library: '@larkspur/ui', tokens: { files: ['tokens.json'] } },
    'tokens.json': { color: { primary: { $value: color } } },
    'node_modules/@larkspur/ui/package.json': { name: '@larkspur/ui', version, types: 'index.d.ts' },
    'node_modules/@larkspur/ui/index.d.ts':
      "import type { FC } from 'react';\nexport declare const Button: FC<{ label: string }>;\n",
  });
  const one = await startConsumer(t, 'web-app', { files: files('#111111', '1.0.0') });
  const two = await startConsumer(t, 'ios-app', { files: files('#222222', '2.0.0') });

  for (const [consumer, color, version] of [[one, '#111111', '1.0.0'], [two, '#222222', '2.0.0']]) {
    const token = await consumer.call('get_design_token', { name: 'color.primary' });
    assert.equal(token.structuredContent.value, color);
    const button = await consumer.call('resolve_component', { intent: 'Button' });
    assert.equal(button.structuredContent?.version, version, button.content[0].text);
  }
  assert.deepEqual(requests, [], 'token and component lookups do not need the guidance catalog');
  assert.match((await one.guidance('web')).structuredContent.sections[0].excerpt, /web form/);
});

test('--guidance-url replaces local guidance; without it, local guidance still works', async (t) => {
  const files = { 'design-system.json': { guidance: [{ component: 'button', platform: 'kiosk', url: `${base}/ios/button` }] } };

  const flag = await startConsumer(t, 'both', { files });
  const kiosk = await flag.guidance('kiosk');
  assert.equal(kiosk.isError, true, 'the lists are not merged');
  assert.match(kiosk.content[0].text, /Available platforms for this component: web, ios\./);

  const local = await startConsumer(t, 'local', { flags: [], files });
  assert.equal((await local.guidance('kiosk')).structuredContent.sections[0].source, `${base}/ios/button`);

  // A failing catalog is reported, never hidden by falling back to the local list.
  const down = await startConsumer(t, 'down', { flags: ['--guidance-url', `${base}/gone.json`], files });
  const res = await down.guidance('kiosk');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /Could not fetch the guidance catalog from .*gone\.json: HTTP 404/);
});

test('a bad catalog is an error that says what to fix', async (t) => {
  for (const [url, expected] of [
    [`${base}/docs`, /returned an HTML page .*not guidance catalog JSON.*Set --guidance-url to the address of the raw file/],
    [`${base}/broken.json`, /broken\.json .*is not valid JSON: .*--guidance-url must return JSON with a "guidance" list/],
    [`${base}/no-list.json`, /not a valid guidance catalog[\s\S]*at guidance/],
    [`${base}/http-page.json`, /guidance url must be an absolute https:\/\/ URL[\s\S]*guidance\[0\]\.url/],
    ['https://localhost:1/guidance.json', /Could not fetch the guidance catalog from https:\/\/localhost:1\/guidance\.json: \S+/],
  ]) {
    const consumer = await startConsumer(t, 'app', { flags: ['--guidance-url', url] });
    const res = await consumer.guidance('web');
    assert.equal(res.isError, true, url);
    assert.match(res.content[0].text, expected);
  }
});

test('a --guidance-url that is not HTTPS stops the server at startup', () => {
  for (const url of ['http://example.com/guidance.json', '../shared/guidance.json']) {
    const run = spawnSync(process.execPath, [serverPath, '--guidance-url', url], { encoding: 'utf8', input: '' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /--guidance-url must be an absolute https:\/\/ URL/);
  }
});
