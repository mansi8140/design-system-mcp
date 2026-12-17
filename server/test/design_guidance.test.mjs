// End-to-end: companies that configure only their own guidance pages. The pages
// are fictional and served from a local HTTPS server; get_design_guidance is
// called on the built server through MCP. No live site is contacted.
import { test, before, after, beforeEach } from 'node:test';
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
const HTML = 'text/html; charset=utf-8';

/** Larkspur Transit: <main>, with navigation inside and outside it. */
const KIOSK = `<!doctype html><html><head><title>Larkspur</title><style>.x{color:red}</style></head><body>
<header><nav><a href="/docs/other">Sitewide navigation entry</a></nav></header>
<main>
  <nav aria-label="On this page"><a href="#p">Table of contents entry</a></nav>
  <h1>Ticket button <span aria-hidden="true">#</span></h1>
  <p>Starts a <a href="/docs/linked">ticket purchase</a>.</p>
  <script>window.tracking = "script text"</script>
  <h2>Placement</h2>
  <p>Put Confirm at the bottom right,
     and Discard at the bottom left.</p>
  <ul><li>Leave 24px between them.</li><li><p>Never stack them.</p><ol start="3"><li>Nested step</li></ol></li></ul>
  <h3><button>Standing <my-term>height</my-term></button></h3>
  <p>Keep <my-term>targets</my-term> below 1200mm.</p>
  <table><tr><th>Size</th><th>Use</th></tr><tr><td>Large</td><td>Entrances</td></tr></table>
  <div><a href="/docs/card">Link card text</a></div>
  <aside><p>Callout: test with gloves.</p></aside>
  <div hidden><p>Hidden panel text</p></div>
  <h2>Wording</h2><p>Start labels with a verb.</p>
</main>
<footer><p>Footer legal text</p></footer></body></html>`;

/** Larkspur's other platform, with the opposite rule. No <main>, only <article>. */
const HANDHELD = `<html><body><div class="menu"><p>Menu outside the article</p></div>
<article><h1>Ticket button</h1><h2>Placement</h2>
<p>Put Confirm at the top left, and Discard in the overflow menu.</p></article></body></html>`;

/** Moss & Reed: plain divs, no landmarks at all. */
const WALLBOARD = `<html><body><nav>Sidebar navigation</nav><aside><p>Sidebar promo</p></aside>
<div>Alerts appear above every dial on the wallboard.</div><h2>Priority</h2><div>Show one alert at a time.</div></body></html>`;

/** Moss & Reed: one section places tiles, another styles them, and neither uses the word "style". */
const TILE = `<main><h1>Tile</h1><p>A tile starts one task.</p>
<h2>Follow the cabinet layout</h2><p>In the top strip, Keep sits at the right end. Abandon sits at the left end when paired with Keep.</p>
<h2>Let lead tiles shine</h2><p>Give a single lead tile a filled surface. All others get a plain surface.</p>
<h2>Spacing</h2><p>Leave one thumb width around each group.</p>
<h2>Wording</h2><p>Start with a verb, even on a lead tile.</p></main>`;

const LONG = `<main><h1>Notice</h1>${Array.from({ length: 20 }, (_, i) => `<h2>Rule ${i}</h2><p>${`Guidance number ${i}. `.repeat(60)}</p>`).join('')}</main>`;

const ROUTES = {
  '/kiosk/ticket': [200, HTML, KIOSK],
  '/handheld/ticket': [200, HTML, HANDHELD],
  '/wallboard/alert': [200, HTML, WALLBOARD],
  '/cabinet/tile': [200, HTML, TILE],
  '/long': [200, HTML, LONG],
  '/script-only': [200, HTML, '<html><body><div id="root"></div><noscript>Please enable JavaScript to read this documentation site.</noscript><script src="/app.js"></script></body></html>'],
  '/login': [200, HTML, '<html><body><h1>Larkspur staff</h1><p>Sign in with your staff account to continue to the docs.</p><form><input type="password"></form></body></html>'],
  '/data.json': [200, 'application/json', '{"components":{}}'],
  '/old': [302, 'text/plain', '', { location: '/handheld/ticket' }],
};

let dir;
let server;
let base;
let requests = [];

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-guidance-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    requests.push(req.url);
    const [status, type, body, headers] = ROUTES[req.url] ?? [404, 'text/plain', 'not found'];
    res.writeHead(status, { 'content-type': type, ...headers }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});

beforeEach(() => {
  requests = [];
});

after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function connectWith(t, config) {
  const project = await mkdtemp(path.join(dir, 'company-'));
  await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), '--project', project],
      env: { NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
      stderr: 'ignore',
    }),
  );
  t.after(() => client.close());
  return client;
}

const larkspur = () => ({
  name: 'Larkspur Transit',
  guidance: [
    { component: 'ticket-button', platform: 'Kiosk', url: `${base}/kiosk/ticket` },
    { component: 'ticket-button', platform: 'handheld', url: `${base}/handheld/ticket` },
    { component: 'alert', platform: 'wallboard', url: `${base}/wallboard/alert` },
  ],
});

const ask = (client, args) => client.callTool({ name: 'get_design_guidance', arguments: args });
const one = (component, platform, ...paths) => ({
  guidance: paths.map((p) => ({ component, platform, url: `${base}${p}` })),
});

test('each platform gets its own rule, heading and source, from a guidance-only config', async (t) => {
  const client = await connectWith(t, larkspur());
  const query = 'where do Confirm and Discard go?';

  const kiosk = await ask(client, { component: 'ticket-button', platform: 'kiosk', query });
  assert.equal(kiosk.isError, undefined, kiosk.content?.[0]?.text);
  assert.deepEqual(kiosk.structuredContent, {
    component: 'ticket-button',
    platform: 'Kiosk',
    query,
    sources: [{ url: `${base}/kiosk/ticket` }],
    count: 1,
    sections: [
      {
        heading: 'Placement',
        path: ['Ticket button', 'Placement'],
        excerpt:
          'Put Confirm at the bottom right, and Discard at the bottom left.\n\n' +
          '- Leave 24px between them.\n- Never stack them.\n  3. Nested step',
        source: `${base}/kiosk/ticket`,
        matched: ['confirm', 'discard'],
      },
    ],
  });
  assert.deepEqual(JSON.parse(kiosk.content[0].text), kiosk.structuredContent);
  assert.deepEqual(requests, ['/kiosk/ticket'], 'reads only the selected page and follows no links');

  const handheld = await ask(client, { component: 'TicketButton', platform: 'Handheld', query });
  assert.equal(handheld.structuredContent.sections.length, 1);
  assert.match(handheld.structuredContent.sections[0].excerpt, /top left/);
  assert.equal(handheld.structuredContent.sections[0].source, `${base}/handheld/ticket`);
});

test('without a query, returns the whole article in reading order, without navigation or page furniture', async (t) => {
  const client = await connectWith(t, larkspur());
  const res = await ask(client, { component: 'ticket-button', platform: 'kiosk' });
  assert.deepEqual(
    res.structuredContent.sections.map((s) => [s.path.join(' > '), s.excerpt]),
    [
      ['Ticket button', 'Starts a ticket purchase.'],
      [
        'Ticket button > Placement',
        'Put Confirm at the bottom right, and Discard at the bottom left.\n\n' +
          '- Leave 24px between them.\n- Never stack them.\n  3. Nested step',
      ],
      [
        'Ticket button > Placement > Standing height',
        'Keep targets below 1200mm.\n\nSize | Use\nLarge | Entrances\n\nCallout: test with gloves.',
      ],
      ['Ticket button > Wording', 'Start labels with a verb.'],
    ],
  );
  assert.doesNotMatch(res.content[0].text, /navigation|contents entry|script text|Footer|Hidden|Link card|color:red/);
});

test('reads <article>, and pages with no landmarks', async (t) => {
  const client = await connectWith(t, larkspur());
  const article = await ask(client, { component: 'ticket-button', platform: 'handheld' });
  assert.doesNotMatch(article.content[0].text, /Menu outside/);

  const plain = await ask(client, { component: 'alert', platform: 'wallboard' });
  assert.deepEqual(
    plain.structuredContent.sections.map((s) => [s.heading, s.excerpt]),
    [
      [null, 'Alerts appear above every dial on the wallboard.'],
      ['Priority', 'Show one alert at a time.'],
    ],
  );
});

test('an unconfigured platform or component is an error naming what is available, and fetches nothing', async (t) => {
  const client = await connectWith(t, larkspur());
  const platform = await ask(client, { component: 'ticket-button', platform: 'wallboard' });
  assert.equal(platform.isError, true);
  assert.match(platform.content[0].text, /on platform "wallboard" in .*design-system\.json\. Available platforms for this component: Kiosk, handheld\./);

  const component = await ask(client, { component: 'slider', platform: 'kiosk' });
  assert.equal(component.isError, true);
  assert.match(component.content[0].text, /"slider" in .*design-system\.json\. Components with guidance: ticket-button, alert\./);
  assert.deepEqual(requests, []);
});

test('a query with no relevant evidence returns no sections and says so', async (t) => {
  const client = await connectWith(t, larkspur());
  // The second query shares one word ("bottom") with the page; that is not evidence.
  for (const query of ['carousel autoplay', 'bottom sheet swipe gesture animation velocity', 'dark theme for ticket button']) {
    const res = await ask(client, { component: 'ticket-button', platform: 'kiosk', query });
    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent.count, 0, query);
    assert.deepEqual(res.structuredContent.sections, []);
    assert.match(res.structuredContent.message, /No section .* matches .*Sections on the page: Ticket button, Placement, Standing height, Wording/);
  }
});

test('a styling question that also names a place returns the styling section, not only placement', async (t) => {
  const client = await connectWith(t, one('tile', 'cabinet', '/cabinet/tile'));
  const headings = async (query) => {
    const res = await ask(client, { component: 'tile', platform: 'cabinet', query });
    return res.structuredContent.sections.map((s) => s.heading);
  };
  // Only "lead" links the query to the styling section, but it is in that section's heading.
  assert.deepEqual(await headings('How should a lead tile be styled in the top strip?'), [
    'Follow the cabinet layout',
    'Let lead tiles shine',
  ]);
  // A placement question still returns only placement.
  assert.deepEqual(await headings('When Keep and Abandon are paired in the top strip, where does each go?'), [
    'Follow the cabinet layout',
  ]);
  // One word in a heading is not evidence when nothing else on the page matches.
  assert.deepEqual(await headings('lead tile haptic vibration sound'), []);
});

test('finds other forms of a query word', async (t) => {
  const client = await connectWith(t, larkspur());
  const res = await ask(client, { component: 'ticket-button', platform: 'kiosk', query: 'confirming' });
  assert.equal(res.structuredContent.sections[0].heading, 'Placement');
});

test('limits a long page and says what was left out', async (t) => {
  const client = await connectWith(t, one('notice', 'lobby', '/long'));
  const all = await ask(client, { component: 'notice', platform: 'lobby' });
  assert.ok(all.structuredContent.count < 20);
  assert.match(all.structuredContent.message, /Left out \d+ later excerpts, under: .*Rule 19/);
  const matches = await ask(client, { component: 'notice', platform: 'lobby', query: 'guidance' });
  assert.equal(matches.structuredContent.count, 5);
  assert.match(matches.structuredContent.message, /best 5 of 20/);
});

test('unreadable pages are errors that say why', async (t) => {
  for (const [route, expected] of [
    ['/script-only', /no readable guidance.*JavaScript/],
    ['/login', /looks like a sign-in page/],
    ['/data.json', /application\/json, not an HTML documentation page/],
    ['/missing', /HTTP 404/],
  ]) {
    const client = await connectWith(t, one('badge', 'kiosk', route));
    const res = await ask(client, { component: 'badge', platform: 'kiosk' });
    assert.equal(res.isError, true, route);
    assert.match(res.content[0].text, expected);
  }
});

test('several pages for one platform are combined; one that fails is reported', async (t) => {
  const client = await connectWith(t, one('ticket', 'kiosk', '/kiosk/ticket', '/missing'));
  const res = await ask(client, { component: 'ticket', platform: 'kiosk', query: 'discard' });
  assert.equal(res.structuredContent.count, 1);
  assert.deepEqual(res.structuredContent.sources, [{ url: `${base}/kiosk/ticket` }]);
  assert.match(res.structuredContent.message, /Incomplete: .*\/missing: HTTP 404/);
});

test('reports a redirect, but not a #fragment in the configured URL; citations leave the fragment out', async (t) => {
  const client = await connectWith(t, {
    guidance: [
      { component: 'ticket', platform: 'old', url: `${base}/old` },
      { component: 'ticket', platform: 'kiosk', url: `${base}/kiosk/ticket#placement` },
    ],
  });
  const old = await ask(client, { component: 'ticket', platform: 'old' });
  assert.deepEqual(old.structuredContent.sources, [{ url: `${base}/old`, redirectedTo: `${base}/handheld/ticket` }]);
  const kiosk = await ask(client, { component: 'ticket', platform: 'kiosk' });
  assert.deepEqual(kiosk.structuredContent.sources, [{ url: `${base}/kiosk/ticket` }]);
});

test('explains a missing or invalid guidance setting', async (t) => {
  const none = await connectWith(t, { name: 'Moss & Reed' });
  const missing = await ask(none, { component: 'alert', platform: 'wallboard' });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /No guidance pages are configured/);

  const http = await connectWith(t, { guidance: [{ component: 'alert', platform: 'wallboard', url: 'http://example.com' }] });
  const invalid = await ask(http, { component: 'alert', platform: 'wallboard' });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /guidance url must be an absolute https:\/\/ URL/);
});
