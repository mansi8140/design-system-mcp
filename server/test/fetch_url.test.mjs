// The shared HTTPS fetch helper: errors never repeat a credential or a query
// value, and every redirect is checked before it is requested. The URL
// handling is unit-tested in-process; requests go through the built server over
// MCP, to local HTTPS and HTTP servers, so no live site is contacted. Every
// secret-looking value here is synthetic.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { redactUrl } from '../dist/shared/fetchUrl.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The server under test: the build by default, or a packed copy (DS_MCP_SERVER=<package>/dist/index.js). */
const SERVER = process.env.DS_MCP_SERVER ?? path.resolve(here, '../dist/index.js');

/** Synthetic values that must never appear in any tool output. */
const FAKE_TOKEN = 'synthetic-query-token-0000';
const FAKE_SIG = 'synthetic-signature-1111';
const FAKE_PASS = 'synthetic-password-2222';
const FAKES = [FAKE_TOKEN, FAKE_SIG, FAKE_PASS];

const TOKENS = JSON.stringify({ color: { $type: 'color', brand: { $value: '#3a7d44' } } });
/** A fictional guidance page for a successful lookup. */
const GUIDE = `<!doctype html><html><body><main><h1>Signal button</h1>
<h2>Placement</h2><p>Put Confirm on the trailing side and Discard on the leading side of the toolbar.</p>
<h2>Wording</h2><p>Start every label with a verb that names the result.</p></main></body></html>`;
const CATALOG = JSON.stringify({ components: { 'primary-action': { package: '@acme/ui', export: 'Button' } } });

let dir;
let server;
let base;
/** A plain-HTTP server that must never receive a request. */
let canary;
let canaryBase;
let requests = [];
let canaryRequests = [];

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-fetch-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });

  canary = http.createServer((req, res) => {
    canaryRequests.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' }).end(TOKENS);
  });
  await new Promise((resolve) => canary.listen(0, '127.0.0.1', resolve));
  canaryBase = `http://localhost:${canary.address().port}`;

  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    requests.push(req.url);
    const { pathname } = new URL(req.url, 'https://localhost');
    const redirect = (location) => res.writeHead(302, { location }).end();
    switch (pathname) {
      case '/tokens.json':
        return res.writeHead(200, { 'content-type': 'application/json' }).end(TOKENS);
      case '/guide':
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(GUIDE);
      case '/catalog.json':
        return res.writeHead(200, { 'content-type': 'application/json' }).end(CATALOG);
      case '/hop1':
        return redirect('/hop2');
      case '/hop2':
        return redirect(`${base}/tokens.json`);
      case '/to-http':
        return redirect('/to-http-2');
      case '/to-http-2':
        // The second hop leaves HTTPS, carrying a synthetic signed-URL query.
        return redirect(`${canaryBase}/tokens.json?sig=${FAKE_SIG}`);
      case '/to-credentials':
        return redirect(`https://user:${FAKE_PASS}@localhost:${server.address().port}/tokens.json`);
      case '/loop':
        return redirect('/loop');
      case '/no-location':
        return res.writeHead(302).end();
      case '/signed-redirect':
        return redirect(`/missing?X-Amz-Signature=${FAKE_SIG}`);
      default:
        return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});

beforeEach(() => {
  requests = [];
  canaryRequests = [];
});

after(async () => {
  server?.close();
  canary?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function connectWith(t, config, flags = []) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  if (config) await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER, '--project', project, ...flags],
      env: { NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
      stderr: 'ignore',
    }),
  );
  t.after(() => client.close());
  return client;
}

/** Calls list_design_tokens against a token URL and returns the whole result as text, for leak checks. */
async function tokensFrom(t, url) {
  const client = await connectWith(t, { tokens: { url } });
  const res = await client.callTool({ name: 'list_design_tokens', arguments: {} });
  return { res, text: JSON.stringify(res) };
}

function assertNoFakes(text) {
  for (const fake of FAKES) assert.ok(!text.includes(fake), `output contains the synthetic value ${fake}`);
}

test('redactUrl removes credentials, query values and the fragment, keeping what helps debugging', () => {
  assert.equal(
    redactUrl(`https://user:${FAKE_PASS}@example.com/a/b.json?token=${FAKE_TOKEN}&ref=main#${FAKE_SIG}`),
    'https://REDACTED@example.com/a/b.json?token=REDACTED&ref=REDACTED',
  );
  assert.equal(redactUrl('https://example.com/tokens.json'), 'https://example.com/tokens.json');
  assert.equal(redactUrl('not a url'), '(an invalid URL)');
  assertNoFakes(redactUrl(`https://${FAKE_TOKEN}@example.com/?k=${FAKE_SIG}`));
});

test('an HTTP error does not repeat a query token', async (t) => {
  const { res, text } = await tokensFrom(t, `${base}/missing?access_token=${FAKE_TOKEN}`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HTTP 404/);
  assert.match(res.content[0].text, /access_token=REDACTED/);
  assertNoFakes(text);
});

test('a network error does not repeat a query token', async (t) => {
  // A port with nothing listening: connection refused.
  const closed = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  const { res, text } = await tokensFrom(t, `https://localhost:${closed}/tokens.json?api_key=${FAKE_TOKEN}`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /Could not fetch design tokens/);
  assertNoFakes(text);
});

test('a URL with a password is refused before any request, without repeating it', async (t) => {
  const { res, text } = await tokensFrom(t, `https://user:${FAKE_PASS}@localhost:${server.address().port}/tokens.json`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /contains a user name or password/);
  assert.deepEqual(requests, []);
  assertNoFakes(text);
});

test('a redirect off HTTPS is refused before it is requested, and its query is redacted', async (t) => {
  const { res, text } = await tokensFrom(t, `${base}/to-http`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /redirected to http:\/\/localhost:\d+\/tokens\.json\?sig=REDACTED, which is not HTTPS/);
  assert.deepEqual(requests, ['/to-http', '/to-http-2']);
  assert.deepEqual(canaryRequests, [], 'the HTTP URL must never be requested');
  assertNoFakes(text);
});

test('a redirect to a URL with a password is refused before it is requested', async (t) => {
  const { res, text } = await tokensFrom(t, `${base}/to-credentials`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /contains a user name or password/);
  assert.deepEqual(requests, ['/to-credentials']);
  assertNoFakes(text);
});

test('an error after a redirect does not repeat the redirect target\'s signature', async (t) => {
  const { res, text } = await tokensFrom(t, `${base}/signed-redirect`);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /HTTP 404/);
  assert.deepEqual(requests, ['/signed-redirect', `/missing?X-Amz-Signature=${FAKE_SIG}`]);
  assertNoFakes(text);
});

test('a redirect loop stops after a few hops; a redirect without Location is an error', async (t) => {
  const loop = await tokensFrom(t, `${base}/loop`);
  assert.equal(loop.res.isError, true);
  assert.match(loop.res.content[0].text, /more than 5 redirects/);
  assert.equal(requests.length, 6);

  const missing = await tokensFrom(t, `${base}/no-location`);
  assert.equal(missing.res.isError, true);
  assert.match(missing.res.content[0].text, /redirect without a Location/);
});

test('HTTPS-to-HTTPS redirects still work, and the configured URL stays the source', async (t) => {
  const { res } = await tokensFrom(t, `${base}/hop1`);
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(res.structuredContent, {
    sources: [`${base}/hop1`],
    count: 1,
    tokens: [{ name: 'color.brand', type: 'color' }],
  });
  assert.deepEqual(requests, ['/hop1', '/hop2', '/tokens.json']);
});

test('a token URL with a query works, and its source does not repeat the query value', async (t) => {
  const client = await connectWith(t, { tokens: { url: `${base}/tokens.json?token=${FAKE_TOKEN}` } });
  const res = await client.callTool({ name: 'get_design_token', arguments: { name: 'color.brand' } });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.equal(res.structuredContent.value, '#3a7d44');
  assert.equal(res.structuredContent.source, `${base}/tokens.json?token=REDACTED`);
  assert.deepEqual(requests, [`/tokens.json?token=${FAKE_TOKEN}`], 'the real URL is still requested');
  assertNoFakes(JSON.stringify(res));
});

const askGuidance = (client) =>
  client.callTool({ name: 'get_design_guidance', arguments: { component: 'button', platform: 'web', query: 'where does Confirm go' } });

test('a successful guidance lookup fetches the URL as configured but cites it without the query secret', async (t) => {
  const url = `${base}/guide?access_token=${FAKE_TOKEN}&lang=en`;
  const client = await connectWith(t, { guidance: [{ component: 'button', platform: 'web', url }] });
  const res = await askGuidance(client);
  assert.equal(res.isError, undefined, res.content?.[0]?.text);

  // The server sent the original query to the page's host.
  assert.deepEqual(requests, [`/guide?access_token=${FAKE_TOKEN}&lang=en`]);

  // The client gets a citation that still names the page and the query's keys.
  const cited = `${base}/guide?access_token=REDACTED&lang=REDACTED`;
  assert.deepEqual(res.structuredContent.sources, [{ url: cited }]);
  assert.ok(res.structuredContent.count >= 1);
  assert.equal(res.structuredContent.sections[0].heading, 'Placement');
  assert.match(res.structuredContent.sections[0].excerpt, /Confirm on the trailing side/);
  for (const section of res.structuredContent.sections) assert.equal(section.source, cited);

  // Neither the text content nor the structured content carries the secret.
  assert.ok(res.content[0].text.includes(cited));
  assertNoFakes(res.content[0].text);
  assertNoFakes(JSON.stringify(res));
});

test('an ordinary public guidance URL is cited exactly as configured', async (t) => {
  const url = `${base}/guide`;
  const client = await connectWith(t, { guidance: [{ component: 'button', platform: 'web', url }] });
  const res = await askGuidance(client);
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  assert.deepEqual(requests, ['/guide']);
  assert.deepEqual(res.structuredContent.sources, [{ url }]);
  for (const section of res.structuredContent.sections) assert.equal(section.source, url);
});

test('the review prompt names flag URLs without their query secrets', async (t) => {
  const client = await connectWith(t, null, [
    '--tokens-url', `${base}/tokens.json?token=${FAKE_TOKEN}`,
    '--guidance-url', `${base}/guidance.json?sig=${FAKE_SIG}`,
  ]);
  const prompt = await client.getPrompt({
    name: 'review_figma_frame',
    arguments: { figma_url: 'https://www.figma.com/design/abc/Example?node-id=1-2' },
  });
  const text = JSON.stringify(prompt);
  assert.match(text, /--tokens-url https:\/\/localhost:\d+\/tokens\.json\?token=REDACTED/);
  assert.match(text, /--guidance-url https:\/\/localhost:\d+\/guidance\.json\?sig=REDACTED/);
  assertNoFakes(text);
});

test('a catalog URL is fetched as configured and cited without its query secret', async (t) => {
  const client = await connectWith(t, { catalog: { url: `${base}/catalog.json?token=${FAKE_TOKEN}` } });
  // list_components still lists a mapping whose package is not installed.
  const res = await client.callTool({ name: 'list_components', arguments: {} });
  assert.equal(res.isError, undefined, res.content?.[0]?.text);
  const entry = res.structuredContent.components.find((c) => c.intent === 'primary-action');
  assert.equal(entry.source, `${base}/catalog.json?token=REDACTED`);
  assert.deepEqual(requests, [`/catalog.json?token=${FAKE_TOKEN}`]);
  assertNoFakes(JSON.stringify(res));
});
