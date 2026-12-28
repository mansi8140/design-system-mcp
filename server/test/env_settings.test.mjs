// End-to-end: one .mcp.json whose "env" block names a docs page, a tokens URL and an installed library, with
// no design-system.json. Each consumer has its own folder and server process, started from that folder the
// way an MCP client does. Pages and tokens are fictional, served from a local HTTPS server.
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

const serverJs = fileURLToPath(new URL('../dist/index.js', import.meta.url));

const BUTTON = `<!doctype html><html><head><title>Button | Larkspur</title></head><body><main>
<h1>Button</h1><p>A button starts an action on the web.</p>
<h2>Choosing a style</h2><p>Use the primary style once per view, for the main action. Use the outline style for every other action.</p>
<h2>Wording</h2><p>Start the label with a verb, such as Save changes.</p>
<h2>In dialogs</h2><p>In a dialog footer, put the primary button last.</p>
<h2>Spacing</h2><p>Leave 8px between buttons. A table row can hold two.</p>
</main></body></html>`;
const ROUTES = {
  '/components/button': ['text/html; charset=utf-8', BUTTON],
  // Says nothing in its <h1>, and nothing about a platform.
  '/usage': ['text/html', '<html><head><title>Button usage</title></head><main><h1>Usage</h1><h2>Style</h2><p>Use the primary style once per view, for the main action.</p></main></html>'],
  '/ios': ['text/html', '<main><h1>Button for iOS</h1><h2>Placement</h2><p>Put the primary button at the bottom of the screen.</p></main>'],
  '/both': ['text/html', '<main><h1>Button</h1><h2>Web placement</h2><p>Put the primary button last.</p><h2>iOS placement</h2><p>Put the primary button at the top right.</p></main>'],
  '/contrast': ['text/html', '<main><h1>Color contrast</h1><h2>Text</h2><p>Button labels need a contrast of 4.5 to 1.</p></main>'],
  '/mapped': ['text/html', '<main><h1>Button</h1><h2>Style</h2><p>Mapped rule: the primary style is for checkout.</p></main>'],
  '/tokens.json': ['application/json', JSON.stringify({
    color: { $type: 'color', brand: { 600: { $value: '#2b6cb0' } }, action: { $value: '{color.brand.600}' } },
  })],
  '/other-tokens.json': ['application/json', JSON.stringify({ color: { action: { $value: '#00ff00' } } })],
};

let dir;
let server;
let base;
let requests = [];
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-env-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    requests.push(req.url);
    const { pathname, search } = new URL(req.url, 'https://localhost');
    if (pathname === '/moved') return void res.writeHead(302, { location: `/components/button${search}` }).end();
    const route =
      pathname === '/guidance.json'
        ? ['application/json', JSON.stringify({ guidance: [{ component: 'button', platform: 'web', url: `${base}/mapped` }] })]
        : ROUTES[pathname];
    res.writeHead(route ? 200 : 404, { 'content-type': route?.[0] ?? 'text/plain' }).end(route?.[1] ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://localhost:${server.address().port}`;
});
beforeEach(() => void (requests = []));
after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const env = (over = {}) => ({
  DESIGN_GUIDANCE_PAGE_URL: `${base}/components/button`,
  DESIGN_TOKENS_URL: `${base}/tokens.json`,
  DESIGN_COMPONENT_LIBRARY: '@company/ui',
  ...over,
});

/** A consumer project with two UI libraries installed. No design-system.json unless `config` is given. */
async function makeProject(config) {
  const project = await mkdtemp(path.join(dir, 'app-'));
  for (const [name, version, component] of [['@company/ui', '4.2.1', 'Button'], ['@other/ui', '9.0.0', 'Tile']]) {
    const root = path.join(project, 'node_modules', name);
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name, version, types: 'index.d.ts' }));
    await writeFile(
      path.join(root, 'index.d.ts'),
      `export interface Props { variant?: 'primary' | 'outline' }\nexport declare function ${component}(props: Props): React.JSX.Element;\n`,
    );
  }
  if (config) await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  return project;
}

/** Starts the server as a client does: from the project's folder, with only the variables in "env". */
async function connect(t, { env: variables = {}, flags = [], config } = {}) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverJs, ...flags],
    cwd: await makeProject(config),
    env: { ...variables, NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
    stderr: 'pipe',
  });
  let log = '';
  transport.stderr.on('data', (d) => (log += d));
  await client.connect(transport);
  t.after(() => client.close());
  return Object.assign(client, { log: () => log });
}

/** A tool's structured result, or its error text. */
async function call(client, name, args = {}) {
  const { isError, content, structuredContent } = await client.callTool({ name, arguments: args });
  return isError ? content[0].text : structuredContent;
}
const ask = (client, query, more = {}) => call(client, 'get_design_guidance', { query, ...more });

test('three variables and no config file: cited guidance, an aliased token and installed props', async (t) => {
  const client = await connect(t, { env: env() });

  const guidance = await ask(client, 'When should a button use the primary style?');
  assert.deepEqual(guidance.sources, [{ url: `${base}/components/button`, title: 'Button' }]);
  assert.equal(guidance.sections[0].heading, 'Choosing a style');
  assert.match(guidance.sections[0].excerpt, /primary style once per view/);
  assert.equal(guidance.sections[0].source, `${base}/components/button`);
  // The page has no configured component or platform, so the result claims none.
  assert.ok(!('component' in guidance) && !('platform' in guidance));

  assert.deepEqual(await call(client, 'get_design_token', { name: 'color.action' }), {
    name: 'color.action',
    value: '#2b6cb0',
    source: `${base}/tokens.json`,
    type: 'color',
    alias: { reference: '{color.brand.600}', resolvedName: 'color.brand.600', resolvedSource: `${base}/tokens.json` },
  });

  const props = await call(client, 'get_component_props', { intent: 'Button', props: ['variant'] });
  assert.deepEqual([props.package, props.version, props.installed], ['@company/ui', '4.2.1', true]);
  assert.deepEqual(props.props[0].choices, ['primary', 'outline']);
  assert.deepEqual(new Set(requests), new Set(['/components/button', '/tokens.json']));
});

test('in single-page mode the question is the only required input', async (t) => {
  const client = await connect(t, { env: env() });
  const tool = (await client.listTools()).tools.find((x) => x.name === 'get_design_guidance');
  assert.deepEqual(tool.inputSchema.required, ['query']);
  // Other sources keep the lookup by component and platform.
  const mapped = await connect(t, { flags: ['--guidance-url', `${base}/guidance.json`] });
  const mappedTool = (await mapped.listTools()).tools.find((x) => x.name === 'get_design_guidance');
  assert.deepEqual(mappedTool.inputSchema.required, ['component', 'platform']);
});

test('a Button page is never evidence for another component or another platform', async (t) => {
  const client = await connect(t, { env: env() });
  for (const [question, more, reason] of [
    ['When should I use a date picker?', {}, /no section about date picker/],
    ['What is the primary style for DatePicker?', {}, /no section about date picker/],
    // The page's text says "table", but the page is not about tables.
    ['How much spacing does a table row need?', {}, /no section about table/],
    ['When should a split button use the primary style?', {}, /no section about split button/],
    ['What spacing does a FareWidget need?', {}, /does not name button, and the page never uses: farewidget/],
    ['Which style is primary?', { component: 'card' }, /no section about card/],
    ['Which style is primary?', { component: 'FareWidget' }, /no section about FareWidget/],
    ['When should a button use the primary style on iOS?', {}, /never mentions iOS/],
    ['Where does the primary button go on an iPhone?', {}, /never mentions iOS/],
    ['When should a button use the primary style?', { platform: 'android' }, /never mentions Android/],
    ['When should a button use the primary style?', { platform: 'kiosk' }, /never mentions kiosk/],
  ]) {
    const answer = await ask(client, question, more);
    assert.equal(answer.count, 0, `${question} ${JSON.stringify(more)}`);
    assert.deepEqual(answer.sections, []);
    assert.match(answer.message, reason);
    assert.match(answer.message, /does not establish an answer/);
  }
});

test('a question about the page\'s own subject that it does not answer says so', async (t) => {
  const client = await connect(t, { env: env() });
  const none = await ask(client, 'How long should the button loading animation last?');
  assert.equal(none.count, 0);
  assert.match(none.message, /No section of the configured page matches the question.*does not establish an answer.*Choosing a style/);
  // Partly covered: the excerpts come back with what the page never mentions.
  const partly = await ask(client, 'Should the primary button style pulse?');
  assert.ok(partly.count > 0);
  assert.deepEqual(partly.notOnPage, ['pulse']);
  assert.match(partly.message, /never uses these words from the question: pulse/);
});

test('a possessive names the component too, with a straight or a curly apostrophe', async (t) => {
  const client = await connect(t, { env: env() });
  for (const question of ["What is a button's primary style for?", 'What is a button’s primary style for?']) {
    const answer = await ask(client, question);
    assert.equal(answer.sections[0]?.heading, 'Choosing a style', question);
    assert.ok(!('notOnPage' in answer), question);
  }
  // It names only that component: another one's possessive is still refused.
  assert.match((await ask(client, "What is a date picker's primary style?")).message, /no section about date picker/);
});

test('what a page covers is read from its own title and headings', async (t) => {
  const question = 'When should a button use the primary style?';
  const client = await connect(t, { env: env() });
  // A section about another component is evidence for that section only.
  const dialog = await ask(client, 'What goes last in a dialog?');
  assert.deepEqual(dialog.sections.map((s) => s.heading), ['In dialogs']);
  assert.match(dialog.message, /Only sections that name dialog/);
  assert.ok((await ask(client, question, { component: 'Button', platform: 'web' })).count > 0);

  const at = (page) => connect(t, { env: { DESIGN_GUIDANCE_PAGE_URL: base + page } });
  const usage = await at('/usage');
  const unlabelled = await ask(usage, question, { platform: 'web' });
  assert.equal(unlabelled.count, 1);
  assert.equal(unlabelled.sources[0].title, 'Button usage');
  assert.match(unlabelled.message, /does not say which platform/);
  const ios = await at('/ios');
  assert.equal((await ask(ios, 'Where does the primary button go on iOS?')).count, 1);
  assert.match((await ask(ios, 'Where does the primary button go on the web?')).message, /never mentions web \(it mentions iOS\)/);
  const both = await at('/both');
  assert.deepEqual((await ask(both, 'Where does the primary button go on iOS?')).sections.map((s) => s.heading), ['iOS placement']);
  assert.equal((await ask(await at('/contrast'), 'What contrast does a button label need?')).count, 1);
});

test('each variable works alone and configures only its own source', async (t) => {
  const missing = { page: /No guidance pages are configured.*DESIGN_GUIDANCE_PAGE_URL/, tokens: /No token source is configured.*DESIGN_TOKENS_URL/ };
  const mappedArgs = { component: 'button', platform: 'web' };
  const only = (name) => connect(t, { env: { [name]: env()[name] } });

  const page = await only('DESIGN_GUIDANCE_PAGE_URL');
  assert.ok((await ask(page, 'primary button style')).count > 0);
  assert.match(await call(page, 'get_design_token', { name: 'color.action' }), missing.tokens);
  assert.match((await call(page, 'list_components')).message, /DESIGN_COMPONENT_LIBRARY/);

  const tokens = await only('DESIGN_TOKENS_URL');
  assert.equal((await call(tokens, 'get_design_token', { name: 'color.action' })).value, '#2b6cb0');
  assert.match(await call(tokens, 'get_design_guidance', mappedArgs), missing.page);
  assert.equal((await call(tokens, 'list_components')).count, 0);

  const library = await only('DESIGN_COMPONENT_LIBRARY');
  assert.equal((await call(library, 'resolve_component', { intent: 'Button' })).version, '4.2.1');
  assert.match(await call(library, 'get_design_guidance', mappedArgs), missing.page);
  assert.match(await call(library, 'get_design_token', { name: 'color.action' }), missing.tokens);
});

test('a library that is not installed is named, and nothing is installed', async (t) => {
  const client = await connect(t, { env: { DESIGN_COMPONENT_LIBRARY: '@company/missing-ui' } });
  for (const tool of ['resolve_component', 'get_component_props']) {
    assert.match(await call(client, tool, { intent: 'Button' }), /library @company\/missing-ui is not installed in .*Run npm install @company\/missing-ui/);
  }
  assert.match((await call(client, 'list_components')).message, /@company\/missing-ui is not installed/);
});

test('a flag wins over the variable, and the variable over the config file, one source at a time', async (t) => {
  const config = {
    library: '@other/ui',
    tokens: { url: `${base}/other-tokens.json` },
    guidance: [{ component: 'button', platform: 'web', url: `${base}/mapped` }],
    components: { cta: { package: '@company/ui', export: 'Button' } },
  };
  const state = async (client, guidanceArgs) => {
    const guidance = await call(client, 'get_design_guidance', guidanceArgs);
    return [
      /Mapped rule/.test(JSON.stringify(guidance.sections)) ? 'mapped' : 'page',
      (await call(client, 'get_design_token', { name: 'color.action' })).value,
      (await call(client, 'list_components')).components.map((c) => c.component).join(),
    ];
  };
  const mapped = { component: 'button', platform: 'web', query: 'primary style' };
  const page = { query: 'primary button style' };

  assert.deepEqual(await state(await connect(t, { config }), mapped), ['mapped', '#00ff00', 'Button,Tile']);
  assert.deepEqual(await state(await connect(t, { config, env: env() }), page), ['page', '#2b6cb0', 'Button,Button']);
  // One variable replaces one setting of the file.
  const one = await connect(t, { config, env: { DESIGN_TOKENS_URL: env().DESIGN_TOKENS_URL } });
  assert.deepEqual(await state(one, mapped), ['mapped', '#2b6cb0', 'Button,Tile']);
  // --guidance-url still means a catalog, and replaces the page.
  const flags = ['--guidance-url', `${base}/guidance.json`, '--tokens-url', `${base}/other-tokens.json`, '--library', '@other/ui'];
  assert.deepEqual(await state(await connect(t, { env: env(), flags }), mapped), ['mapped', '#00ff00', 'Tile']);
  // An empty variable counts as not set, and a bad one does not matter when a flag replaces it.
  const ignored = { DESIGN_GUIDANCE_PAGE_URL: '', DESIGN_COMPONENT_LIBRARY: ' ', DESIGN_TOKENS_URL: 'not a url' };
  const overridden = await connect(t, { config, env: ignored, flags: ['--tokens-url', `${base}/tokens.json`] });
  assert.deepEqual(await state(overridden, mapped), ['mapped', '#2b6cb0', 'Button,Tile']);
});

test('query values stay out of citations, errors, the prompt and the log', async (t) => {
  const secret = 'sig=s3cret-value';
  const signed = (p) => `${base}${p}?${secret}`;
  const good = await connect(t, { env: env({ DESIGN_GUIDANCE_PAGE_URL: `${signed('/moved')}#style`, DESIGN_TOKENS_URL: signed('/tokens.json') }) });
  const guidance = await ask(good, 'primary button style');
  assert.equal(guidance.sources[0].url, `${base}/moved?sig=REDACTED`);
  assert.equal(guidance.sources[0].redirectedTo, `${base}/components/button?sig=REDACTED`);
  const prompt = await good.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: 'https://www.figma.com/design/x' } });
  assert.match(prompt.messages[0].content.text, /DESIGN_GUIDANCE_PAGE_URL https:.*one page, https:/s);
  const bad = await connect(t, { env: env({ DESIGN_GUIDANCE_PAGE_URL: signed('/gone'), DESIGN_TOKENS_URL: signed('/gone') }) });
  const errors = [await ask(bad, 'primary'), await call(bad, 'get_design_token', { name: 'color.action' })];
  for (const error of errors) assert.match(error, /\/gone\?sig=REDACTED: HTTP 404/);
  const everything = JSON.stringify([guidance, await call(good, 'get_design_token', { name: 'color.action' }), prompt, errors, good.log(), bad.log()]);
  assert.doesNotMatch(everything, /s3cret/);
  assert.ok(requests.includes(`/moved?${secret}`), 'the URL is requested as configured');
});

test('a data file is not a guidance page, and a bad value stops the server with its name', async (t) => {
  const json = await connect(t, { env: { DESIGN_GUIDANCE_PAGE_URL: `${base}/guidance.json` } });
  assert.match(await ask(json, 'primary button'), /returned Content-Type application\/json, not an HTML documentation page\. Set DESIGN_GUIDANCE_PAGE_URL/);
  for (const [name, value, message] of [
    ['DESIGN_GUIDANCE_PAGE_URL', 'http://design.example.com/button?k=s3cret', /DESIGN_GUIDANCE_PAGE_URL must be an absolute https:\/\/ URL/],
    ['DESIGN_TOKENS_URL', 'tokens.json', /DESIGN_TOKENS_URL must be an absolute https:\/\/ URL/],
    ['DESIGN_COMPONENT_LIBRARY', 'https://www.npmjs.com/package/x', /DESIGN_COMPONENT_LIBRARY must be an npm package name/],
  ]) {
    const run = spawnSync(process.execPath, [serverJs], { input: '', encoding: 'utf8', env: { PATH: process.env.PATH, [name]: value } });
    assert.equal(run.status, 2);
    assert.match(run.stderr, message);
    assert.doesNotMatch(run.stderr, /s3cret/);
  }
});
