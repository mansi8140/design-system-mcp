// End-to-end: configuring the server entirely from its command line, the way
// a team does in Claude Code's .mcp.json, with no design-system.json. Starts
// the built server over stdio from a temporary project outside this repo and
// calls the tools through MCP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverJs = path.resolve(here, '../dist/index.js');
const repoGuide = path.resolve(here, '../../examples/react/example.design.md');

/** A UI library as npm installs it: package.json plus type declarations. */
const ACME_UI = {
  'package.json': JSON.stringify({ name: '@acme/ui', version: '1.2.3', types: './index.d.ts' }),
  'index.d.ts': `
export declare function Button(props: { children?: React.ReactNode }): React.JSX.Element;
export declare const TextInput: React.ForwardRefExoticComponent<{ value?: string }>;
export declare function useAcme(): void;
`,
};

let dir;
let server;
let guideUrl;
let primary;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-flags-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  const guide = await readFile(repoGuide, 'utf8');
  // Expected value comes from the guide's own front matter, not a copy in the test.
  primary = /^colors:\n(?:  .*\n)*?  primary: "(#[0-9a-f]{6})"$/m.exec(guide)[1];
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    // A DESIGN.md guide served as text/markdown from a path without a .md extension.
    if (req.url === '/design/example/raw') {
      return void res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' }).end(guide);
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  guideUrl = `https://localhost:${server.address().port}/design/example/raw`;
});

after(async () => {
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** A developer's project outside this repo. No design-system.json unless `config` is given. */
async function makeProject({ installAcme = false, config, files = {} } = {}) {
  const project = await mkdtemp(path.join(dir, 'app-'));
  await writeFile(path.join(project, 'package.json'), JSON.stringify({ name: 'app', private: true }));
  if (installAcme) {
    for (const [file, text] of Object.entries(ACME_UI)) {
      const full = path.join(project, 'node_modules/@acme/ui', file);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, text);
    }
  }
  if (config) await writeFile(path.join(project, 'design-system.json'), JSON.stringify(config));
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(project, name), text);
  return project;
}

async function connect(t, project, flags) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [serverJs, '--project', project, ...flags],
      // Trust the test's self-signed certificate; the server still requires HTTPS.
      env: { NODE_EXTRA_CA_CERTS: path.join(dir, 'cert.pem') },
      stderr: 'ignore',
    }),
  );
  t.after(() => client.close());
  return client;
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });

test('URL only: --tokens-url serves tokens with no design-system.json', async (t) => {
  const project = await makeProject();
  const client = await connect(t, project, ['--tokens-url', guideUrl]);

  const token = await call(client, 'get_design_token', { name: 'colors.primary' });
  assert.equal(token.isError, undefined, token.content?.[0]?.text);
  assert.equal(token.structuredContent.value, primary);
  assert.equal(token.structuredContent.source, guideUrl);

  const list = await call(client, 'list_design_tokens', { prefix: 'colors' });
  assert.deepEqual(list.structuredContent.sources, [guideUrl]);

  const components = await call(client, 'list_components');
  assert.equal(components.isError, undefined, components.content?.[0]?.text);
  assert.equal(components.structuredContent.count, 0);
  assert.match(components.structuredContent.message, /supplies tokens, not components.*pass --library <npm package>/);
});

test('library only: --library lists components with installed versions', async (t) => {
  const project = await makeProject({ installAcme: true });
  const client = await connect(t, project, ['--library', '@acme/ui']);

  const list = await call(client, 'list_components');
  assert.equal(list.isError, undefined, list.content?.[0]?.text);
  assert.deepEqual(
    list.structuredContent.components.map((c) => [c.intent, c.import, c.version, c.source]),
    [
      ['button', "import { Button } from '@acme/ui';", '1.2.3', 'library @acme/ui'],
      ['text-input', "import { TextInput } from '@acme/ui';", '1.2.3', 'library @acme/ui'],
    ],
  );

  const token = await call(client, 'get_design_token', { name: 'colors.primary' });
  assert.equal(token.isError, true);
  assert.match(token.content[0].text, /No token source is configured\. Pass --tokens-url/);
});

test('both flags: a token with its source URL and a component with its installed version', async (t) => {
  const project = await makeProject({ installAcme: true });
  const client = await connect(t, project, ['--tokens-url', guideUrl, '--library', '@acme/ui']);

  const token = await call(client, 'get_design_token', { name: 'colors.primary' });
  assert.equal(token.isError, undefined, token.content?.[0]?.text);
  assert.deepEqual(
    { value: token.structuredContent.value, source: token.structuredContent.source },
    { value: primary, source: guideUrl },
  );

  const button = await call(client, 'resolve_component', { intent: 'Button' });
  assert.equal(button.isError, undefined, button.content?.[0]?.text);
  assert.equal(button.structuredContent.import, "import { Button } from '@acme/ui';");
  assert.equal(button.structuredContent.version, '1.2.3');
  assert.equal(button.structuredContent.installed, true);
});

test('with a config file, each flag replaces only its own setting', async (t) => {
  const project = await makeProject({
    installAcme: true,
    config: {
      library: '@other/ui',
      tokens: { files: ['tokens.json'] },
      components: { 'primary-action': { package: '@acme/ui', export: 'Button' } },
    },
    files: { 'tokens.json': JSON.stringify({ color: { primary: { $value: '#123456' } } }) },
  });

  // --library replaces "library"; "tokens" and "components" still come from the file.
  const libraryOnly = await connect(t, project, ['--library', '@acme/ui']);
  const fromFile = await call(libraryOnly, 'get_design_token', { name: 'color.primary' });
  assert.deepEqual(
    { value: fromFile.structuredContent.value, source: fromFile.structuredContent.source },
    { value: '#123456', source: 'tokens.json' },
  );
  const listed = await call(libraryOnly, 'list_components');
  assert.equal(listed.structuredContent.message, undefined, 'the file\'s @other/ui must not be read');
  assert.deepEqual(listed.structuredContent.components.map((c) => [c.intent, c.source]), [
    ['button', 'library @acme/ui'],
    ['primary-action', 'design-system.json'],
    ['text-input', 'library @acme/ui'],
  ]);

  // --tokens-url replaces "tokens"; "library" still comes from the file.
  const urlOnly = await connect(t, project, ['--tokens-url', guideUrl]);
  const fromUrl = await call(urlOnly, 'get_design_token', { name: 'colors.primary' });
  assert.equal(fromUrl.structuredContent.source, guideUrl);
  const replaced = await call(urlOnly, 'get_design_token', { name: 'color.primary' });
  assert.equal(replaced.isError, true, 'the file\'s token files must not be read');
  const fileLibrary = await call(urlOnly, 'list_components');
  assert.match(fileLibrary.structuredContent.message, /library @other\/ui is not installed/);
});

test('--config still names the config file, and flags apply on top of it', async (t) => {
  const project = await makeProject({ installAcme: true });
  const configPath = path.join(dir, 'shared-design-system.json');
  await writeFile(configPath, JSON.stringify({ components: { cta: { package: '@acme/ui', export: 'Button' } } }));
  const client = await connect(t, project, ['--config', configPath, '--library', '@acme/ui']);

  const cta = await call(client, 'resolve_component', { intent: 'cta' });
  assert.equal(cta.isError, undefined, cta.content?.[0]?.text);
  assert.equal(cta.structuredContent.version, '1.2.3');
  const input = await call(client, 'resolve_component', { intent: 'text-input' });
  assert.equal(input.structuredContent.source, 'library @acme/ui');
});

test('with no config file and no flags, tools say how to configure the server', async (t) => {
  const project = await makeProject();
  const client = await connect(t, project, []);
  const res = await call(client, 'list_components');
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /Could not read design system config at .*design-system\.json.*pass --tokens-url, --library and\/or --guidance-url/);
});

test('an invalid flag stops the server at startup with a message naming it', () => {
  for (const [flags, message] of [
    [['--tokens-url', 'http://example.com/tokens.json'], /--tokens-url must be an absolute https:\/\/ URL/],
    [['--library', 'https://mantine.dev'], /--library must be an npm package name/],
  ]) {
    const run = spawnSync(process.execPath, [serverJs, '--project', dir, ...flags], { input: '', encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, message);
    assert.match(run.stderr, /Usage: design-system-mcp/);
  }
});
