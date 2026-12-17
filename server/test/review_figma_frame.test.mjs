// End-to-end: starts the built server over stdio and checks the
// review_figma_frame prompt the way an MCP client (Claude Code) sees it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = path.resolve(here, '../../examples/react');
const fluent = path.resolve(here, '../../examples/fluent');
const SAVE = '<Button type="submit" appearance="danger">Save</Button>';
const FRAME = 'https://www.figma.com/design/abc123/Example?node-id=1-12';

async function connect(args = ['--project', example]) {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(here, '../dist/index.js'), ...args],
      stderr: 'ignore',
    }),
  );
  return client;
}

test('review_figma_frame is listed with a required figma_url and an optional context', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const { prompts } = await client.listPrompts();
  const prompt = prompts.find((p) => p.name === 'review_figma_frame');
  assert.ok(prompt, `prompt not listed; got: ${prompts.map((p) => p.name).join(', ')}`);
  assert.deepEqual(
    prompt.arguments.map(({ name, required }) => ({ name, required })),
    [
      { name: 'figma_url', required: true },
      { name: 'context', required: false },
    ],
  );
});

test('prompt includes the frame link and the project mapping and tokens', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  const res = await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME } });
  assert.equal(res.messages.length, 1);
  const text = res.messages[0].content.text;
  assert.ok(text.includes(FRAME));
  assert.match(text, /Mapped component intents \(look up with resolve_component\): primary-action/);
  assert.match(text, /Design tokens \(look up with get_design_token\): color\.primary/);
  assert.match(text, /Make no edits until the developer approves/);
});

test('missing figma_url is rejected', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  await assert.rejects(client.getPrompt({ name: 'review_figma_frame', arguments: {} }));
});

test('prompt text comes from the project config, not the server', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ds-other-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(
    path.join(dir, 'design-system.json'),
    JSON.stringify({ components: { 'date-input': { package: '@acme/ui', export: 'DatePicker' } } }),
  );
  const client = await connect(['--project', dir]);
  t.after(() => client.close());

  const text = (await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME } }))
    .messages[0].content.text;
  assert.match(text, /intents \(look up with resolve_component\): date-input\n/);
  assert.match(text, /tokens \(look up with get_design_token\): \(none configured\)/);
  assert.match(text, /guidance pages \(read with get_design_guidance\): \(none configured\)/);
  // The review instructions are the same for every design system: nothing library-specific.
  assert.doesNotMatch(text, /mantine|fluent|primary-action|color\.primary|appearance/i);
});

/** The review instructions that keep evidence apart and make context-dependent advice conditional. */
function assertEvidenceRules(text) {
  assert.match(text, /Keep three kinds of evidence apart/);
  assert.match(text, /- Design guidance: what the configured guidance says\. Quote it briefly and cite its section and source URL\./);
  assert.match(text, /- Component API: what the installed component accepts\. Cite the declaration file and installed version from get_component_props/);
  assert.match(text, /Whether a prop value is accepted doesn't depend on layout, so state it without conditions\./);
  assert.match(text, /- Inference: what you conclude from the supplied frame, code or context\./);
  assert.match(text, /name the missing fact and make the recommendation conditional/);
  assert.match(text, /Give a single recommendation only when the supplied material states the fact\./);
  assert.match(text, /A prop it marks unverified is not known to be invalid/);
  assert.match(text, /Findings by source/);
  assertComponentBeforeIntent(text);
}

/** A component named in code is looked up by name; an intent is assigned only on evidence, and never inferred back from the component. */
function assertComponentBeforeIntent(text) {
  assert.match(text, /When the supplied code names a component \(for example the tag of a JSX element\), look that component up by its name\./);
  assert.match(text, /Assign a design intent separately, and only when the frame or the context supplied with this request supports it\./);
  assert.match(text, /A mapping tells you which component implements an intent; finding that component in the code doesn't prove the reverse/);
  assert.match(text, /record its intent as undetermined and name the fact that would decide it/);
  assert.match(text, /Call resolve_component with the name of each component the code names, and with each intent you assigned in step 2\./);
  assert.match(text, /- A table: element \| Figma value \| component \(package@version\) \| intent \| token → value \| match\?/);
  assert.match(text, /An undetermined intent doesn't block API findings\./);
  assert.match(text, /state component API findings definitely wherever the declarations or the type checker settle them/);
  // The old example steered every reviewer to one intent before its priority was known.
  assert.doesNotMatch(text, /main call to action/);
  assert.doesNotMatch(text, /intent → component/);
}

test('every review gets the evidence rules, with or without context', async (t) => {
  const client = await connect();
  t.after(() => client.close());
  const text = (await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME } })).messages[0].content.text;
  assertEvidenceRules(text);
  assert.doesNotMatch(text, /Context supplied with this request/);
});

test('Fluent Save button, code only: the code is delivered and the layout fact is left open', async (t) => {
  const client = await connect(['--project', fluent]);
  t.after(() => client.close());
  const text = (
    await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME, context: SAVE } })
  ).messages[0].content.text;
  assert.ok(text.includes(`Context supplied with this request (code, notes or facts about the layout):\n${SAVE}\n`));
  assert.match(text, /Design guidance pages \(read with get_design_guidance\): button \(web\), button \(ios\)/);
  assert.match(text, /If code was supplied with this request, continue with that code alone and say the frame was not read/);
  assertEvidenceRules(text);
  // The prompt itself doesn't decide the hierarchy: no answer for this case is baked in.
  assert.doesNotMatch(text, /appearance="primary"|sole primary/);
});

test('Fluent Save button with layout context: the stated fact reaches the reviewer verbatim', async (t) => {
  const client = await connect(['--project', fluent]);
  t.after(() => client.close());
  const context = `${SAVE}\nLayout: Save is the sole primary action in this form; Cancel sits to its right.`;
  const text = (
    await client.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: FRAME, context } })
  ).messages[0].content.text;
  assert.ok(text.includes(context));
  assertEvidenceRules(text);
});
