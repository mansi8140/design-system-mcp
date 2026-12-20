// End-to-end: two projects from one config, each reached by a fresh MCP client with only its URL.
// Runs against the entry Vercel calls (api/demo.js) and the declarations npm run build:demo prepared.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Record every file the server reads, to show each project's reads stay in its own folder.
const reads = [];
const realReadFile = fs.promises.readFile;
fs.promises.readFile = (file, ...rest) => {
  reads.push(String(file));
  return realReadFile(file, ...rest);
};
syncBuiltinESMExports();
const { createDemoHandler, PAGES_DIR } = await import('../dist/demo/app.js');
const { PROJECTS_DIR } = await import('../dist/demo/projects.js');

const PUBLIC = 'https://preview-abc.vercel.app';
const prepareScript = fileURLToPath(new URL('../dist/demo/prepare.js', import.meta.url));
const prepare = (source, out) => promisify(execFile)(process.execPath, [prepareScript, '--source', source, '--out', out]);

async function serve(t, handler) {
  const app = createServer(handler);
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  return `http://localhost:${app.address().port}`;
}

async function connect(t, url) {
  const client = new Client({ name: 'developer', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  t.after(() => client.close());
  return client;
}

/** Calls a tool and returns its result, or its error text. The client also validates it against the output schema. */
async function call(client, name, args) {
  const { isError, content, structuredContent } = await client.callTool({ name, arguments: args });
  return isError ? content[0].text : structuredContent;
}

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A copy of demo/ with its config changed. */
async function editedDemo(t, edit) {
  const source = path.join(await tempDir(t), 'demo');
  await cp(PAGES_DIR, source, { recursive: true });
  const file = path.join(source, 'design-system.config.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  await edit(config, source);
  await writeFile(file, JSON.stringify(config));
  return source;
}

const config = JSON.parse(await readFile(path.join(PAGES_DIR, 'design-system.config.json'), 'utf8'));
const VERSIONS = { booking: '37.31.0', 'check-in': '36.27.0' };
const variant = { intent: 'Button', props: ['variant'] };

let handler;
const savedEnv = { ...process.env };
before(async () => {
  delete process.env.PUBLIC_BASE_URL;
  Object.assign(process.env, { VERCEL_ENV: 'preview', VERCEL_URL: 'preview-abc.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'prod.vercel.app' });
  ({ default: handler } = await import('../api/demo.js?projects'));
});
after(() => void (process.env = savedEnv));

async function both(t) {
  const base = await serve(t, handler);
  return {
    base,
    booking: await connect(t, `${base}/projects/booking/mcp`),
    checkIn: await connect(t, `${base}/projects/check-in/mcp`),
  };
}

test('both projects return the same shared token and guidance, citing public HTTPS sources', async (t) => {
  const { base, booking, checkIn } = await both(t);
  const token = { name: 'color.action.warning' };
  const guide = { component: 'button', platform: 'web', query: 'which button uses the warning style in a two-step deletion' };
  const answers = await Promise.all(
    [booking, checkIn].map(async (c) => [await call(c, 'get_design_token', token), await call(c, 'get_design_guidance', guide)]),
  );
  assert.deepEqual(answers[0], answers[1]);
  const [found, guidance] = answers[0];
  assert.equal(found.value, '#a8281c');
  assert.equal(found.source, `${PUBLIC}/tokens.json`);
  assert.deepEqual(guidance.sources, [{ url: `${PUBLIC}/guides/button` }]);
  assert.ok(guidance.sections.some((s) => /Use the warning style once, on the button that carries out the deletion/.test(s.excerpt)));

  const served = await fetch(`${base}/tokens.json`);
  assert.match(served.headers.get('content-type'), /application\/json/);
  assert.equal((await served.json()).color.action.warning.$value, found.value);
});

test('the same question about Button.variant gets each project its own version\'s answer', async (t) => {
  const { booking, checkIn } = await both(t);
  const results = { booking: await call(booking, 'get_component_props', variant), 'check-in': await call(checkIn, 'get_component_props', variant) };
  for (const [id, result] of Object.entries(results)) {
    assert.equal(result.package, '@primer/react');
    assert.equal(result.version, VERSIONS[id]);
    assert.equal(result.versionSource, 'project-configured');
    assert.ok(!('installed' in result));
    assert.equal(result.props[0].exhaustive, true);
    // The answer agrees with the declaration file it cites.
    const cited = await readFile(path.join(PROJECTS_DIR, id, 'node_modules/@primer/react', result.props[0].declaredIn.file), 'utf8');
    const declared = [.../type VariantType = ([^;]+);/.exec(cited)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(result.props[0].choices, declared);
  }
  assert.deepEqual(results.booking.props[0].choices, ['default', 'primary', 'invisible', 'danger', 'link']);
  assert.deepEqual(results['check-in'].props[0].choices, ['default', 'primary', 'invisible', 'danger']);
});

test('FareCard is available in Booking only', async (t) => {
  const { booking, checkIn } = await both(t);
  const listed = await call(booking, 'list_components', { query: 'fare' });
  assert.deepEqual(listed.components.map((c) => [c.component, c.package, c.version]), [['FareCard', '@fernhollow/booking-ui', '1.0.0']]);
  assert.match(listed.components[0].source, /bundled fixture/);
  const props = await call(booking, 'get_component_props', { intent: 'FareCard' });
  assert.equal(props.partial, false);
  assert.deepEqual(props.props.find((p) => p.name === 'emphasis').choices, ['standard', 'lowest', 'selected']);

  assert.equal((await call(checkIn, 'list_components', { query: 'fare' })).count, 0);
  const missing = await call(checkIn, 'resolve_component', { intent: 'FareCard' });
  assert.match(missing, /No component is mapped to "FareCard"/);
  assert.doesNotMatch(missing, /node_modules|\/dist\//);
});

test('a name two libraries export needs the package, and a re-export reads that project\'s version', async (t) => {
  const { booking } = await both(t);
  const ask = { intent: 'Spinner', props: ['size'] };
  assert.match(await call(booking, 'get_component_props', ask), /more than one package: @primer\/react, @fernhollow\/booking-ui\. Pass package/);
  assert.equal((await call(booking, 'list_components', { query: 'spinner' })).count, 2);
  for (const [pkg, version] of [['@primer/react', '37.31.0'], ['@fernhollow/booking-ui', '1.0.0']]) {
    const spinner = await call(booking, 'get_component_props', { ...ask, package: pkg });
    assert.deepEqual([spinner.package, spinner.version], [pkg, version]);
    assert.match(spinner.declaration.file, pkg === '@primer/react' ? /^lib\/Spinner/ : /^@primer\/react\/lib\/Spinner/);
    assert.equal(spinner.props[0].status, 'declared');
  }
  assert.match(await call(booking, 'resolve_component', { intent: 'Spinner', package: 'antd' }), /not available from package "antd"/);
});

test('switching between endpoints, in turn and at once, never mixes their package data', async (t) => {
  const { booking, checkIn } = await both(t);
  const summary = async (client) => {
    const { version, props } = await call(client, 'get_component_props', variant);
    return `${version} ${props[0].choices.includes('link')}`;
  };
  for (let i = 0; i < 10; i++) {
    assert.equal(await summary(booking), '37.31.0 true');
    assert.equal(await summary(checkIn), '36.27.0 false');
  }
  const mixed = await Promise.all(Array.from({ length: 20 }, (_, i) => summary(i % 2 ? booking : checkIn)));
  assert.deepEqual(mixed, Array.from({ length: 20 }, (_, i) => (i % 2 ? '37.31.0 true' : '36.27.0 false')));
});

test('every file read for a project is in its own folder or a shared source, with one copy of each configured package', async (t) => {
  // A fresh copy, so nothing is cached, under a node_modules holding a decoy Primer and the fixture.
  const dir = await tempDir(t);
  for (const [name, version] of [['@primer/react', '99.0.0'], ['@fernhollow/booking-ui', '1.0.0']]) {
    await mkdir(path.join(dir, 'node_modules', name), { recursive: true });
    await writeFile(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version, types: 'index.d.ts' }));
    await writeFile(path.join(dir, 'node_modules', name, 'index.d.ts'), 'export declare function FareCard(): JSX.Element;\n');
  }
  const projectsDir = path.join(dir, 'projects');
  await cp(PROJECTS_DIR, projectsDir, { recursive: true });
  const base = await serve(t, createDemoHandler({ baseUrl: () => PUBLIC, projectsDir }));
  for (const [id, version] of Object.entries(VERSIONS)) {
    const client = await connect(t, `${base}/projects/${id}/mcp`);
    reads.length = 0;
    const { components } = await call(client, 'list_components', {});
    for (const c of components) await call(client, 'get_component_props', { intent: c.component, package: c.package });
    const root = path.join(projectsDir, id) + path.sep;
    assert.ok(reads.filter((f) => f.startsWith(root)).length > 100);
    assert.deepEqual(reads.filter((f) => !f.startsWith(root) && !f.startsWith(PAGES_DIR)), []);
    const primer = reads.filter((f) => /@primer\/react\/package\.json$/.test(f) && fs.existsSync(f));
    assert.deepEqual([...new Set(primer.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).version))], [version]);
  }
});

test('an unknown project is an error naming the configured ones', async (t) => {
  const base = await serve(t, handler);
  for (const id of ['payments', 'constructor', '__proto__', 'booking%2f..']) {
    await assert.rejects(connect(t, `${base}/projects/${id}/mcp`), /Unknown project .*Projects in this demo: booking, check-in/);
    const res = await fetch(`${base}/projects/${id}/mcp`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 404);
  }
  assert.equal((await fetch(`${base}/projects/booking/mcp`)).status, 405);
  assert.equal((await fetch(`${base}/projects/booking`)).status, 404);
});

test('the page offers each project as valid JSON with one URL, a command, a plain URL and the config in Git', async (t) => {
  const base = await serve(t, handler);
  const html = await (await fetch(`${base}/projects`)).text();
  assert.ok(!html.includes('{{'));
  const text = (id) =>
    new RegExp(`id="${id}">([^]*?)</(?:pre|p|dd)>`).exec(html)[1].replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const id of ['booking', 'check-in']) {
    const url = `${PUBLIC}/projects/${id}/mcp`;
    assert.deepEqual(JSON.parse(text(`${id}-config`)), { mcpServers: { [`${id}-design`]: { serverUrl: url } } });
    assert.equal(text(`${id}-command`), `claude mcp add --transport http ${id}-design ${url}`);
    assert.equal(text(`${id}-url`), url);
    // The expected answers shown on the page are the server's.
    const client = await connect(t, `${base}/projects/${id}/mcp`);
    const { version, props } = await call(client, 'get_component_props', variant);
    const shown = text(`answer-${id}`);
    assert.ok(shown.includes(version));
    assert.equal(shown.startsWith('Yes'), props[0].choices.includes('link'));
    for (const choice of props[0].choices) assert.match(shown, new RegExp(`\\b${choice}\\b`));
  }
  assert.deepEqual(JSON.parse(text('projects-config')), config);
  for (const [, target] of html.matchAll(/data-copy="([^"]+)"/g)) assert.ok(html.includes(`id="${target}"`), target);
  assert.match(await (await fetch(base)).text(), /href="\/projects">Try two projects</);
});

test('editing one shared token and one version, then rebuilding, changes the answers', async (t) => {
  const source = await editedDemo(t, async (edited, dir) => {
    edited.projects['check-in'].componentLibraries[0].version = VERSIONS.booking;
    const tokens = path.join(dir, 'tokens.json');
    await writeFile(tokens, (await readFile(tokens, 'utf8')).replace('#a8281c', '#7a1fa2'));
  });
  const projectsDir = path.join(path.dirname(source), 'projects');
  const base = await serve(t, createDemoHandler({ baseUrl: () => PUBLIC, pagesDir: source, projectsDir }));

  // Before the build has run, the endpoint says so instead of answering from something else.
  const res = await fetch(`${base}/projects/booking/mcp`, { method: 'POST', body: '{}' });
  assert.equal(res.status, 503);
  assert.match((await res.json()).error.message, /Run npm run build:demo/);

  await prepare(source, projectsDir);
  for (const id of ['booking', 'check-in']) {
    const client = await connect(t, `${base}/projects/${id}/mcp`);
    assert.equal((await call(client, 'get_design_token', { name: 'color.action.warning' })).value, '#7a1fa2');
    const button = await call(client, 'get_component_props', variant);
    assert.deepEqual([button.version, button.props[0].choices.includes('link')], [VERSIONS.booking, true]);
  }
});

test('a config mistake fails the build with the reason', async (t) => {
  const cases = [
    [(c) => (c.projects.booking.componentLibraries[0].version = '^37.0.0'), /one exact version/],
    // Only the fixture, so this case needs no download.
    [(c) => (c.projects = { booking: { displayName: 'Booking', componentLibraries: [{ package: '@fernhollow/booking-ui', version: '2.0.0' }] } }), /bundled with the demo at 1\.0\.0; the config asks for 2\.0\.0/],
    [(c) => (c.tokensUrl = 'https://example.com/tokens.json'), /not a source bundled with this demo\. Available: \/tokens\.json/],
    [(c) => (c.guidance[0].url = '/guides/button'), /Unrecognized key/],
    [(c) => (c.projects['Check In'] = c.projects['check-in']), /lowercase letters/],
  ];
  for (const [edit, reason] of cases) {
    const source = await editedDemo(t, edit);
    await assert.rejects(prepare(source, path.join(path.dirname(source), 'projects')), (err) => reason.test(err.stderr));
  }
});
