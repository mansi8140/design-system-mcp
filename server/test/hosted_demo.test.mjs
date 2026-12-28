// End-to-end: the hosted demo as a visitor meets it. Starts the built service
// and connects a fresh MCP client over Streamable HTTP with only the URL.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDemoHandler, PAGES_DIR } from '../dist/demo/app.js';

const entry = fileURLToPath(new URL('../dist/demo/index.js', import.meta.url));
const QUESTION =
  'Our account deletion flow has two steps. Should both Delete buttons use the warning style, and is red alone enough?';

const envWith = (env) => {
  const { PUBLIC_BASE_URL, NODE_ENV, ...rest } = process.env;
  return { ...rest, PORT: '0', ...env };
};

/** Starts the service on a free port and returns its local address, read from its log. */
async function start(env = {}) {
  const child = spawn(process.execPath, [entry], { env: envWith(env), stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let log = '';
    child.stderr.on('data', (d) => {
      log += d;
      const found = /running at (http:\S+)/.exec(log);
      if (found) resolve(found[1]);
    });
    child.on('exit', () => reject(new Error(log)));
  });
  return { child, url };
}

async function connect(t, base) {
  const client = new Client({ name: 'visitor', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  t.after(() => client.close());
  return client;
}

const ask = (client, args) =>
  client.callTool({ name: 'get_design_guidance', arguments: { component: 'button', platform: 'web', ...args } });

let demo;
before(async () => {
  demo = await start();
});
after(() => demo?.child.kill());

test('a visitor with only the URL gets both parts of the answer and a citation that opens the guide', async (t) => {
  const client = await connect(t, demo.url);
  const { isError, structuredContent } = await ask(client, { query: QUESTION });
  assert.ok(!isError);

  const answering = (pattern) => structuredContent.sections.find((s) => pattern.test(s.excerpt));
  const style = answering(/Use the warning style once, on the button that carries out the deletion/);
  const wording = answering(/The consequence must be clear with the color removed/);
  assert.match(style.excerpt, /first button only opens the confirmation step/);
  assert.match(wording.excerpt, /Permanently delete account/);

  assert.equal(style.source, `${demo.url}/guides/button`);
  const page = await fetch(style.source);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const html = await page.text();
  assert.ok(html.includes(style.heading) && html.includes(wording.heading));
});

test('the demo offers one read-only tool, with no input for URLs, packages or paths', async (t) => {
  const client = await connect(t, demo.url);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ['get_design_guidance']);
  assert.equal(tools[0].annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties).sort(), ['component', 'platform', 'query']);
  assert.equal(client.getServerCapabilities().prompts, undefined);
  assert.match(client.getInstructions(), /"button" on platform "web"/);
});

test('URLs and paths given as names are only names: the error lists what is available', async (t) => {
  const client = await connect(t, demo.url);
  for (const component of ['https://example.com/', '../../package.json', '/etc/passwd']) {
    const { isError, content } = await ask(client, { component });
    assert.equal(isError, true);
    assert.equal(
      content[0].text,
      `No guidance is configured for component "${component}" in the Fernhollow demo. Components with guidance: button.`,
    );
  }
  const { content } = await ask(client, { platform: 'ios' });
  assert.match(content[0].text, /Available platforms for this component: web/);
});

test('editing the guide changes the answer, and an unreadable guide does not reveal its path', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(PAGES_DIR, dir, { recursive: true });
  const app = createServer(
    createDemoHandler({ baseUrl: () => `http://localhost:${app.address().port}`, pagesDir: dir }),
  );
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const client = await connect(t, `http://localhost:${app.address().port}`);

  const guide = path.join(dir, 'button.html');
  const original = await readFile(guide, 'utf8');
  await writeFile(guide, original.replace('Use the warning style once', 'Use the warning style sparingly'));
  const { content } = await ask(client, { query: QUESTION });
  assert.match(content[0].text, /Use the warning style sparingly/);
  assert.doesNotMatch(content[0].text, /Use the warning style once/);

  await rm(guide);
  t.mock.method(console, 'error', () => {});
  const broken = await ask(client, {});
  assert.equal(broken.isError, true);
  assert.equal(broken.content[0].text, 'Could not read button guidance for web.');
});

test('PUBLIC_BASE_URL sets the MCP URL on the page and the citations', async (t) => {
  const hosted = await start({ PUBLIC_BASE_URL: 'https://demo.example.com/', NODE_ENV: 'production' });
  t.after(() => hosted.child.kill());
  const html = await (await fetch(hosted.url)).text();
  assert.match(html, /value="https:\/\/demo\.example\.com\/mcp"/);
  assert.match(html, /claude mcp add --transport http fernhollow-demo https:\/\/demo\.example\.com\/mcp/);
  assert.ok(html.includes(QUESTION));
  assert.ok(!html.includes('{{') && !html.includes('localhost'));
  const { structuredContent } = await ask(await connect(t, hosted.url), { query: QUESTION });
  assert.deepEqual(structuredContent.sources, [{ url: 'https://demo.example.com/guides/button' }]);
});

test('on Vercel, citations use the production domain, whether or not Vercel has already read the body', async (t) => {
  const vercel = { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'my-demo.vercel.app', VERCEL_URL: 'my-demo-abc.vercel.app' };
  const saved = { ...process.env };
  t.after(() => void (process.env = saved));
  process.env = { ...envWith(vercel) };
  const { default: handler } = await import('../api/demo.js');

  for (const bodyAlreadyRead of [false, true]) {
    const app = createServer(async (req, res) => {
      if (bodyAlreadyRead) {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        Object.defineProperty(req, 'body', { get: () => (raw ? JSON.parse(raw) : undefined) });
      }
      handler(req, res);
    });
    await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
    t.after(() => app.close());
    const base = `http://localhost:${app.address().port}`;
    const { structuredContent } = await ask(await connect(t, base), { query: QUESTION });
    assert.deepEqual(structuredContent.sources, [{ url: 'https://my-demo.vercel.app/guides/button' }]);
    const bad = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    assert.equal(bad.status, 400);
  }
});

test('the setup guide is linked from the landing page and shows the same files as the README', async () => {
  assert.match(await (await fetch(demo.url)).text(), /<a [^>]*href="\/setup">Use your own design system<\/a>/);
  const page = await fetch(`${demo.url}/setup`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(!html.includes('{{'));

  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const own = /## Use your own design system\n[^]*?(?=\n## )/.exec(readme)[0];
  const documented = [...own.matchAll(/```json\n([^]*?)\n```/g)].map((m) => m[1]);
  const shown = ['one-file-json', 'mcp-json', 'design-system-json'].map((id) => new RegExp(`<pre id="${id}">([^]*?)</pre>`).exec(html)[1]);
  assert.deepEqual(shown, documented);
  shown.forEach((text) => JSON.parse(text));

  // Every example says which build it works with: the npm ones run the published version and use only what
  // it reads, and DESIGN_DOCS_URL, which it ignores, runs a build of this repository.
  const root = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
  const jsonIn = (text) => [...text.matchAll(/```json\n([^]*?)\n```/g)].map((m) => m[1]);
  assert.deepEqual(jsonIn(/## Use your own design system\n[^]*?(?=\n## )/.exec(root)[0]), documented);
  for (const text of [documented[0], documented[1]]) {
    const { args, env = {} } = JSON.parse(text).mcpServers['design-system'];
    assert.deepEqual(args, ['-y', '@mansi8140/design-system-mcp@0.2.0']);
    assert.ok(!('DESIGN_DOCS_URL' in env));
  }
  const unreleased = /<pre id="unreleased-json">([^]*?)<\/pre>/.exec(html)[1];
  assert.deepEqual(jsonIn(/## Unreleased: one design-system URL\n[^]*?(?=\n## )/.exec(root)[0]), [unreleased]);
  const { args, env } = JSON.parse(unreleased).mcpServers['design-system'];
  assert.match(args[1], /^--package=.*\.tgz$/);
  assert.deepEqual(Object.keys(env), ['DESIGN_DOCS_URL']);

  const notices = (text) => [...text.replace(/<[^>]+>|\*\*/g, '').matchAll(/Works (?:only )?with (?:npm 0\.2\.0|the unreleased build)/g)].map(([m]) => m);
  const [npm, build] = ['Works with npm 0.2.0', 'Works only with the unreleased build'];
  assert.deepEqual(notices(html), [npm, npm, build]);
  assert.deepEqual(notices(root), [npm, npm, build, build]);
  assert.deepEqual(notices(own), [npm, npm]);

  const reference = await readFile(new URL('../../docs/reference.md', import.meta.url), 'utf8');
  const { engines } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const [, minimum] = /^>=(\d+\.\d+)\.0$/.exec(engines.node);
  for (const text of [html, root, readme]) assert.ok(text.includes(`Node.js ${minimum} or later`));
  for (const text of [html, root, readme, reference]) {
    assert.doesNotMatch(text, /pending publication|not on npm yet|until 0\.2\.0 is published|Node\.js 20/i);
  }
});

test('the worked example quotes the guide and links to that section', async () => {
  const landing = await (await fetch(demo.url)).text();
  const guide = await (await fetch(`${demo.url}/guides/button`)).text();
  const quote = /The guide says: “([^”]+)”/.exec(landing)[1];
  const [, anchor, heading] = /href="\/guides\/button#([\w-]+)">Read the source: ([^<]+)</.exec(landing);
  const section = new RegExp(`<h2 id="${anchor}">${heading}</h2>([^]*?)<h2`).exec(guide);
  assert.ok(section?.[1].includes(quote));
});

test('every stylesheet and script the pages use is served', async () => {
  const paths = new Set();
  for (const page of ['/', '/projects', '/setup', '/guides/button', '/assets/site.css']) {
    const text = await (await fetch(demo.url + page)).text();
    for (const [found] of text.matchAll(/\/assets\/[\w.-]+/g)) paths.add(found);
  }
  assert.equal(paths.size, 2);
  const types = { css: 'text/css', js: 'text/javascript' };
  for (const asset of paths) {
    const res = await fetch(demo.url + asset);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type').startsWith(types[asset.split('.').pop()]));
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), await readFile(path.join(PAGES_DIR, asset)));
  }
});

test('a missing or unusable public address stops the service at startup', () => {
  for (const env of [
    { NODE_ENV: 'production' },
    { PUBLIC_BASE_URL: 'http://demo.example.com' },
    { PUBLIC_BASE_URL: 'https://demo.example.com/some/path' },
    { PUBLIC_BASE_URL: 'demo.example.com' },
  ]) {
    const { status, stderr } = spawnSync(process.execPath, [entry], { env: envWith(env), encoding: 'utf8', timeout: 10_000 });
    assert.equal(status, 2);
    assert.match(stderr, /PUBLIC_BASE_URL/);
  }
});

test('other methods, paths and bad bodies get a plain refusal', async () => {
  const status = async (url, init) => (await fetch(demo.url + url, init)).status;
  const post = (body) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body,
  });
  assert.equal(await status('/mcp'), 405);
  assert.equal(await status('/mcp', post('{')), 400);
  assert.equal(await status('/mcp', post('x'.repeat(70_000))), 413);
  assert.equal(await status('/', { method: 'POST' }), 405);
  assert.equal(await status('/button.html'), 404);
  assert.equal(await status('/guides/%2e%2e/%2e%2e/package.json'), 404);
});
