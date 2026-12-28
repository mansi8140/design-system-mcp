// End-to-end: looking components up from the code that uses them, without a configured library.
// Starts the built server over stdio on a small monorepo of made-up packages. Nothing is downloaded.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const serverJs = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const json = (value) => JSON.stringify(value);

/** A public package that re-exports its button from an inner one, as Fluent does. */
const orchard = (version, looks) => ({
  '@orchard/react/package.json': json({ name: '@orchard/react', version, types: './index.d.ts', peerDependencies: { react: '*' }, dependencies: { '@orchard/button': version } }),
  '@orchard/react/index.d.ts': `import { Button } from '@orchard/button';\nimport { ButtonProps } from '@orchard/button';\nexport { Button }\nexport { ButtonProps }\nexport declare const useOrchard: () => void;\n`,
  '@orchard/react/Link.d.ts': `import * as React from 'react';\ndeclare const Link: React.FC<{ to: string }>;\nexport default Link;\n`,
  '@orchard/button/package.json': json({ name: '@orchard/button', version, types: './index.d.ts', peerDependencies: { react: '*' } }),
  '@orchard/button/index.d.ts': `import * as React from 'react';\nexport type ButtonProps = {\n  /** How it looks. */\n  look?: ${looks};\n  label: string;\n};\nexport declare const Button: React.FC<ButtonProps>;\n`,
});
const company = {
  '@company/ui/package.json': json({ name: '@company/ui', version: '4.2.0', types: './index.d.ts', peerDependencies: { react: '*' } }),
  '@company/ui/index.d.ts': `import * as React from 'react';\nexport declare const Button: React.FC<{ tone?: 'calm' | 'loud' }>;\nexport declare const Toast: React.FC<{ text: string }>;\n`,
};
const under = (dir, files) => Object.fromEntries(Object.entries(files).map(([f, text]) => [`${dir}/node_modules/${f}`, text]));
const app = (name, dependencies) => json({ name, private: true, dependencies });

const FILES = {
  'package.json': json({ name: 'repo', private: true }),
  // Two apps, each with its own version of the library.
  'apps/shop/package.json': app('shop', { '@orchard/react': '9.1.0', react: '1.0.0' }),
  ...under('apps/shop', orchard('9.1.0', "'plain' | 'bold'")),
  'apps/shop/node_modules/react/package.json': json({ name: 'react', version: '1.0.0' }),
  'apps/shop/src/Save.tsx': `// import { Button as SaveButton } from '@company/ui';\nimport { Button as SaveButton } from '@orchard/react';\nexport const Save = () => <SaveButton label="Save" />;\n`,
  'apps/shop/src/Forms.tsx': `import * as Orchard from '@orchard/react'\nimport GoLink from '@orchard/react/Link'\nimport { SaveButton } from './ui'\nimport { Confirm } from '@/Confirm'\nimport { Button as Passed } from './ui'\nconst { Button: Lazy } = require('@orchard/react')\nexport const F = () => <><Orchard.Button label="a" /><GoLink to="/" /><SaveButton busy /><Confirm /><Passed label="b" /><Lazy label="c" /></>\n`,
  'apps/shop/src/ui/index.ts': `export { SaveButton } from './SaveButton';\nexport { Button } from '@orchard/react';\n`,
  // No semicolons, as many projects write it.
  'apps/shop/src/ui/SaveButton.tsx': `import type { ReactNode } from 'react'\nimport { Button } from '@orchard/react'\n\ninterface SaveButtonProps {\n  /** Shows that saving is under way. */\n  busy?: boolean\n  size?: 'small' | 'large'\n}\n\nexport function SaveButton({ busy = false, size }: SaveButtonProps) {\n  return <Button look="bold" label={busy ? 'Saving' : 'Save'} />\n}\n`,
  'apps/shop/src/Confirm.tsx': `import { forwardRef } from 'react';\nimport { Button, type ButtonProps } from '@orchard/react';\ntype ConfirmProps = ButtonProps & { sure: boolean };\nexport const Confirm = forwardRef<HTMLButtonElement, ConfirmProps>((props, ref) => <Button {...props} />);\n`,
  'apps/shop/tsconfig.json': `{\n  // Path aliases.\n  "compilerOptions": { "paths": { "@/*": ["./src/*"], } },\n}`,
  'apps/admin/package.json': app('admin', { '@orchard/react': '8.0.3' }),
  ...under('apps/admin', orchard('8.0.3', "'plain'")),
  'apps/admin/src/Save.tsx': `import { Button as SaveButton } from '@orchard/react';\nexport const Save = () => <SaveButton label="Save" />;\n`,
  // Two libraries with a Button, and a package that is declared but not installed.
  'apps/both/package.json': app('both', { '@orchard/react': '9.1.0', '@company/ui': '4.2.0' }),
  ...under('apps/both', { ...orchard('9.1.0', "'plain' | 'bold'"), ...company }),
  'apps/partial/package.json': app('partial', { '@orchard/react': '9.1.0', '@company/ui': '4.2.0' }),
  ...under('apps/partial', orchard('9.1.0', "'plain'")),
  'apps/partial/src/Old.tsx': `import { Button } from '@company/ui';\nexport const Old = () => <Button />;\n`,
};

let repo;
before(async () => {
  repo = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-use-')));
  for (const [file, text] of Object.entries(FILES)) {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), text);
  }
});
after(() => repo && rm(repo, { recursive: true, force: true }));

/** Connects with no config file and no settings, unless given. */
async function connect(t, project = '.', env = {}) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [serverJs, '--project', path.join(repo, project)], env, stderr: 'ignore' }),
  );
  await client.listTools(); // So the client checks each result against its output schema.
  t.after(() => client.close());
  const call = async (name, args) => {
    const { isError, content, structuredContent } = await client.callTool({ name, arguments: args });
    return isError ? content[0].text : structuredContent;
  };
  return { resolve: (args) => call('resolve_component', args), props: (args) => call('get_component_props', args), client };
}

test('an aliased import is followed to the public export, its installed version and its declaration', async (t) => {
  const { resolve, props } = await connect(t);
  const file = 'apps/shop/src/Save.tsx';
  const found = await resolve({ intent: 'SaveButton', file });
  assert.equal(found.component, 'Button');
  assert.equal(found.import, "import { Button } from '@orchard/react';");
  assert.equal(found.version, '9.1.0');
  assert.deepEqual(found.usedAs, { name: 'SaveButton', from: '@orchard/react' });
  assert.equal(found.note, undefined, 'nothing was assumed');

  // The file is enough; the import alone is too; the library's own name for it also works.
  for (const args of [
    { intent: 'SaveButton', file },
    { intent: '<SaveButton />', file },
    { intent: 'Button', file },
    { intent: 'SaveButton', file, import: "import { Button as SaveButton } from '@orchard/react'" },
    { intent: 'SaveButton', file: 'apps/shop/src/New.tsx', import: "import {\n  useOrchard,\n  Button as SaveButton,\n} from '@orchard/react';\n<SaveButton label='x' />" },
  ]) {
    const read = await props({ ...args, props: ['look', 'tone'] });
    assert.equal(read.package, '@orchard/react', json(args));
    assert.equal(read.declaration.file, '@orchard/button/index.d.ts');
    const [look, tone] = read.props;
    assert.deepEqual(look.choices, ['plain', 'bold']);
    assert.equal(look.exhaustive, true);
    assert.equal(tone.status, 'not-declared');
  }
});

test('the import decides, not the configured preference, which only new code uses', async (t) => {
  const { resolve, props } = await connect(t, 'apps/both', { DESIGN_COMPONENT_LIBRARY: '@company/ui' });
  const statement = "import { Button as SaveButton } from '@orchard/react'";
  const used = await props({ intent: 'SaveButton', import: statement, props: ['look'] });
  assert.equal(used.package, '@orchard/react');
  assert.equal(used.props[0].status, 'declared');
  assert.match(used.note, /configured library is @company\/ui; the code imports this component from @orchard\/react/);
  assert.match(await resolve({ intent: 'SaveButton', import: statement, package: '@company/ui' }), /imports SaveButton from '@orchard\/react', not from @company\/ui/);

  assert.equal((await resolve({ intent: 'Button' })).package, '@company/ui');
  assert.equal((await resolve({ intent: 'Button', file: 'src/New.tsx' })).package, '@company/ui');
});

test('two apps in one repository each get their own installed version; a snippet alone says what was assumed', async (t) => {
  const { props } = await connect(t);
  const ask = (file) => props({ intent: 'SaveButton', file, props: ['look'] });
  const [shop, admin] = [await ask('apps/shop/src/Save.tsx'), await ask(path.join(repo, 'apps/admin/src/Save.tsx'))];
  assert.deepEqual([shop.version, shop.props[0].choices], ['9.1.0', ['plain', 'bold']]);
  assert.deepEqual([admin.version, admin.props[0].choices], ['8.0.3', ['plain']]);

  const snippet = { intent: 'SaveButton', import: "import { Button as SaveButton } from '@orchard/react';" };
  assert.match(await props(snippet), new RegExp(`@orchard/react is not installed for ${repo}, .*No other package was checked`));
  const inShop = await (await connect(t, 'apps/shop')).props(snippet);
  assert.equal(inShop.version, '9.1.0');
  assert.match(inShop.note, /No source file was given, so packages were looked up from the project root, .*apps\/shop/);
});

test('new code: one verified library is used, two are offered with one question, and the answer is passed as package', async (t) => {
  const one = await (await connect(t, 'apps/shop')).resolve({ intent: 'Button' });
  assert.equal(one.package, '@orchard/react');
  assert.match(one.source, /only dependency of .*apps\/shop that exports it/);

  const { resolve, props } = await connect(t);
  for (const lookup of [resolve, props]) {
    const choice = await lookup({ intent: 'Button', file: 'apps/both/src/New.tsx' });
    assert.equal(choice.status, 'choose-library');
    assert.equal(choice.question, 'Which Button should I use?');
    assert.deepEqual(choice.candidates.map((c) => `${c.package}@${c.version}`).sort(), ['@company/ui@4.2.0', '@orchard/react@9.1.0']);
    assert.equal(choice.package, undefined, 'none is chosen');
  }
  const chosen = await props({ intent: 'Button', file: 'apps/both/src/New.tsx', package: '@company/ui' });
  assert.deepEqual(chosen.props.map((p) => p.name), ['tone']);
  // Only one of the two has a Toast.
  assert.equal((await resolve({ intent: 'Toast', file: 'apps/both/src/New.tsx' })).package, '@company/ui');
});

test('a missing package is named, and no other library stands in for it', async (t) => {
  const { resolve } = await connect(t);
  const used = await resolve({ intent: 'Button', file: 'apps/partial/src/Old.tsx' });
  assert.match(used, /@company\/ui is not installed for .*apps\/partial.*No other package was checked in its place/);
  const fresh = await resolve({ intent: 'Button', file: 'apps/partial/src/New.tsx' });
  assert.match(fresh, /@company\/ui is listed in .*apps\/partial\/package\.json but not installed.*@orchard\/react@9\.1\.0 does export it, but was not chosen/);
  assert.equal((await resolve({ intent: 'Button', file: 'apps/partial/src/New.tsx', package: '@orchard/react' })).version, '9.1.0');
  const preferred = await (await connect(t, 'apps/shop', { DESIGN_COMPONENT_LIBRARY: '@company/ui' })).resolve({ intent: 'Button' });
  assert.match(preferred, /library @company\/ui is not installed/);
});

test("a local wrapper's own props are kept apart from the library's", async (t) => {
  const { resolve, props } = await connect(t);
  const file = 'apps/shop/src/Forms.tsx';
  const wrapper = await props({ intent: 'SaveButton', file, props: ['busy', 'look'] });
  assert.equal(wrapper.status, 'local-component');
  assert.equal(wrapper.package, undefined);
  assert.equal(wrapper.declaration.file, 'apps/shop/src/ui/SaveButton.tsx');
  assert.deepEqual(wrapper.usedAs.through, ['apps/shop/src/ui/index.ts']);
  assert.equal(wrapper.partial, false);
  assert.deepEqual(wrapper.props.map((p) => [p.name, p.status]), [['busy', 'declared'], ['look', 'not-declared']]);
  const [button] = wrapper.underlying;
  assert.deepEqual([button.component, button.package, button.version], ['Button', '@orchard/react', '9.1.0']);
  assert.deepEqual(button.props.map((p) => [p.name, p.status]), [['busy', 'not-declared'], ['look', 'declared']]);
  assert.equal((await resolve({ intent: 'SaveButton', file })).status, 'local-component');

  // Found through a tsconfig path; it takes the library's props as well as its own.
  const confirm = await props({ intent: 'Confirm', file });
  assert.deepEqual(confirm.props.map((p) => p.name).sort(), ['label', 'look', 'sure']);
  assert.equal(confirm.props.find((p) => p.name === 'look').declaredIn.file, '@orchard/button/index.d.ts');

  // A file that only passes the library's export on is not a wrapper.
  const passed = await resolve({ intent: 'Passed', file });
  assert.equal(passed.package, '@orchard/react');
  assert.deepEqual(passed.usedAs.through, ['apps/shop/src/ui/index.ts']);
});

test('namespace and subpath imports are followed; a form that is not read is named, not guessed at', async (t) => {
  const { resolve, props } = await connect(t);
  const file = 'apps/shop/src/Forms.tsx';
  assert.equal((await resolve({ intent: 'Orchard.Button', file })).import, "import { Button } from '@orchard/react';");
  const link = await props({ intent: 'GoLink', file });
  assert.deepEqual([link.import, link.package, link.props[0].name], ["import GoLink from '@orchard/react/Link';", '@orchard/react', 'to']);
  assert.match(await resolve({ intent: 'Lazy', file }), /uses Lazy, but no import that can be read.*Not read: require/);
  assert.match(await resolve({ intent: 'X', import: "import { X } from './x'" }), /Pass file as well/);
  assert.match(await resolve({ intent: 'X', file, import: "import { X } from '~/x'" }), /looks like a path alias/);
});

test('packages linked by pnpm are read with the dependencies beside them', async (t) => {
  const store = (name) => path.join(repo, 'apps/linked/node_modules/.pnpm', name, 'node_modules');
  // Three packages deep: each one's dependency is only beside the folder its link leads to.
  const files = {
    ...orchard('9.3.0', 'Look'),
    '@orchard/looks/package.json': json({ name: '@orchard/looks', version: '9.3.0', types: './index.d.ts' }),
    '@orchard/looks/index.d.ts': "export type Look = 'plain' | 'woven';\n",
  };
  files['@orchard/button/index.d.ts'] = `import type { Look } from '@orchard/looks';\n${files['@orchard/button/index.d.ts']}`;
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(store(file.split('/')[1]), file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  await mkdir(path.join(repo, 'apps/linked/node_modules/@orchard'), { recursive: true });
  await symlink(path.join(store('react'), '@orchard/react'), path.join(repo, 'apps/linked/node_modules/@orchard/react'), 'dir');
  await symlink(path.join(store('button'), '@orchard/button'), path.join(store('react'), '@orchard/button'), 'dir');
  await symlink(path.join(store('looks'), '@orchard/looks'), path.join(store('button'), '@orchard/looks'), 'dir');
  const read = await (await connect(t)).props({ intent: 'B', file: 'apps/linked/a.tsx', import: "import { Button as B } from '@orchard/react'" });
  assert.deepEqual([read.version, read.declaration.file, read.props[0].choices], ['9.3.0', '@orchard/button/index.d.ts', ['plain', 'woven']]);
});

test('the tool descriptions say to follow the import, and that a guidance question needs no lookup', async (t) => {
  const { client } = await connect(t, '.', { DESIGN_DOCS_URL: 'https://localhost:1/' });
  const { tools } = await client.listTools();
  const described = (name) => tools.find((tool) => tool.name === name).description;
  assert.match(described('resolve_component'), /Not needed for questions about when or how to use a component/);
  assert.match(described('resolve_component'), /do not ask which library it is/);
  assert.ok(tools.find((tool) => tool.name === 'get_component_props').inputSchema.properties.file);
});
