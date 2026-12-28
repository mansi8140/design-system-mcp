// End-to-end: a project that sets only DESIGN_DOCS_URL. The built server finds the relevant pages of a
// fictional design system (support/quillhaven.mjs) from its landing page, running page scripts in a real
// headless browser, and answers over MCP. No live site is contacted.
//
// These tests need Chrome, Edge or Playwright's browser; without one they fail and name the install command.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startQuillhaven } from './support/quillhaven.mjs';

const serverJs = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const noBrowser = new URL('./support/no-browser.mjs', import.meta.url).href;

const DELETION =
  'Our settings screen lets someone delete their account in two steps. How should we present the first action and ' +
  'the final confirmation? Cite the guidance you used.';
const SELECTION = 'People can pick any number of newsletters from a short list. Which control should we use?';
const UNCOVERED = 'How should we format currency on invoices?';
const UPLOAD = 'After a file upload fails, where should we show the error, what should it say, and how can the user retry?';

let site;
let project;
before(async () => {
  site = await startQuillhaven();
  project = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-docs-'));
});
beforeEach(() => {
  site.requests.length = 0;
  site.otherRequests.length = 0;
});
after(async () => {
  await site?.close();
  if (project) await rm(project, { recursive: true, force: true });
});

/** Starts the server as an MCP client does. DESIGN_DOCS_URL is the only design-system setting unless more is given. */
async function connect(t, docsPath, { env = {}, flags = [], node = [], cwd = project } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...node, serverJs, ...flags],
    cwd,
    env: { ...(docsPath === undefined ? {} : { DESIGN_DOCS_URL: site.base + docsPath }), ...env, NODE_EXTRA_CA_CERTS: site.cert },
    stderr: 'pipe',
  });
  let log = '';
  transport.stderr.on('data', (d) => (log += d));
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  t.after(() => client.close());
  return Object.assign(client, { log: () => log });
}

/** The tool's structured result, or its error text. */
async function ask(client, query, more = {}) {
  const { isError, content, structuredContent } = await client.callTool({ name: 'get_design_guidance', arguments: { query, ...more } });
  return isError ? content[0].text : structuredContent;
}
const cited = (answer) => answer.sources.map((s) => s.url.replace(site.base, '')).sort();
const textFrom = (answer, page) => answer.sections.filter((s) => s.source === site.base + page).map((s) => s.excerpt).join('\n');
const headings = (answer) => answer.sections.map((s) => s.heading);

/** What the deletion question must bring back, wherever the site is mounted. */
function assertDeletionEvidence(answer, at) {
  assert.deepEqual(cited(answer), [`${at}/habits/parting-with-data`, `${at}/pieces/button`]);
  const pattern = textFrom(answer, `${at}/habits/parting-with-data`);
  assert.match(pattern, /Use the Slate button, place it last on the settings page/);
  assert.match(pattern, /type the account nickname, keep the Ember button locked for 4 seconds/, 'the passage added by JavaScript');
  assert.match(textFrom(answer, `${at}/pieces/button`), /single Ember button per sheet/);
  for (const heading of ['First step: the doorway', 'Last step: the farewell sheet', 'Ember']) assert.ok(headings(answer).includes(heading), heading);
}

test('the fixture hides one link and one passage from a reader that does not run JavaScript', async () => {
  for (const [route, hidden] of [['/', 'parting-with-data'], ['/habits/parting-with-data', '4 seconds']]) {
    const client = await import('node:https');
    const html = await new Promise((resolve, reject) =>
      client.get(site.base + route, { rejectUnauthorized: false }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d)).on('end', () => resolve(body));
      }).on('error', reject));
    assert.match(html, /<h1>/);
    assert.ok(!html.includes(hidden), `${hidden} must not be in the HTML of ${route}`);
  }
});

test('a docs section under a path: an account-deletion question cites the pattern and Button, and nothing outside the path is read', async (t) => {
  // As a person would paste it: without the trailing slash, which the server adds with a redirect.
  const client = await connect(t, '/teams/quillhaven');
  assertDeletionEvidence(await ask(client, DELETION), '/teams/quillhaven');

  const checkbox = await ask(client, SELECTION);
  assert.doesNotMatch(SELECTION, /checkbox/i);
  assert.deepEqual(cited(checkbox), ['/teams/quillhaven/pieces/checkbox']);
  assert.match(checkbox.sections[0].excerpt, /any number of items from a list, including none. Show at most 9/);
  assert.equal(checkbox.sections[0].heading, 'When it fits');

  const none = await ask(client, UNCOVERED);
  assert.equal(none.count, 0);
  assert.deepEqual([none.sections, none.sources], [[], []]);
  assert.match(none.message, /Insufficient evidence: \d+ pages under https:\S+\/teams\/quillhaven\/ were searched/);
  assert.ok(none.searched.pagesRead.some((p) => p.title === 'Parting with data'));

  // Careers and the tracker are linked, "/moved-away" redirects out, and "/teams/quillhaven-old/" only looks similar.
  assert.ok(site.requests.includes('/teams/quillhaven/moved-away'), 'the redirect is met');
  const strayed = site.requests.filter((r) => !r.startsWith('/teams/quillhaven/') && r !== '/teams/quillhaven' && r !== '/sitemap.xml');
  assert.deepEqual(strayed, []);
  assert.deepEqual(site.otherRequests, []);
  assert.ok(none.searched.linksOutsideScope >= 3);
});

test('a whole site from its homepage answers the same question, and stays on the site', async (t) => {
  const client = await connect(t, '/');
  assertDeletionEvidence(await ask(client, DELETION), '');
  assert.deepEqual(site.otherRequests, []);
});

test('follow-up questions reuse the pages already read', async (t) => {
  const client = await connect(t, '/teams/quillhaven/');
  await ask(client, DELETION);
  // One HTML request for each page, however often it was needed. Its scripts are requested by the browser.
  const pages = site.requests.filter((r) => !/\.(js|json|xml)$/.test(r));
  assert.equal(new Set(pages).size, pages.length, pages.join(' '));
  site.requests.length = 0;
  await ask(client, 'How tall is a button?');
  assert.deepEqual(site.requests.filter((r) => !/\.(js|json)$/.test(r)), []);
});

test('a usage question gets no change history; a question about changes does', async (t) => {
  const client = await connect(t, '/teams/quillhaven/');
  const usage = await ask(client, 'When should I use an Ember button to destroy data, without relying on color alone?');
  assert.ok(headings(usage).includes('Ember'));
  assert.doesNotMatch(JSON.stringify(usage.sections), /May 2031|change history|Recent changes/i);

  for (const question of ['What changed recently in the Button component?', 'When was the Slate button introduced?', 'Show me the change history of Button']) {
    const changes = await ask(client, question);
    assert.match(JSON.stringify(changes.sections), /2031|2030/, question);
  }
  assert.match(JSON.stringify((await ask(client, 'What changed recently in the Button component?')).sections), /Renamed the Coal button to Slate/);

  // Only the change log mentions Coal. That is said, not passed off as guidance or as nothing found.
  const onlyLog = await ask(client, 'Where does the Coal button go?');
  assert.doesNotMatch(JSON.stringify(onlyLog.sections), /Coal/);
  assert.match(onlyLog.message, /change history.*left out/i);
});

test('a history that is part of the product is guidance, not a change log', async () => {
  const { isChangeHistory } = await import('../dist/guidance/docsSearch.js');
  for (const path of [['Order history'], ['Patterns', 'Browsing history']]) assert.equal(isChangeHistory({ path, pageName: path[0] }), false);
  for (const path of [['Button', 'Recent changes'], ['Changelog'], ['Release notes', '4.0'], ["What's new"]]) assert.equal(isChangeHistory({ path, pageName: path[0] }), true);
});

test('a question with a scene-setting sentence finds the section that answers it, whatever words the scene uses', async (t) => {
  const client = await connect(t, '/atlas/');
  const answer = await ask(
    client,
    'Our onboarding flow lets guests tick as many hobbies as they like out of twelve choices. Which control should we use, and how should we label and lay it out?',
  );
  assert.match(textFrom(answer, '/atlas/tickbox'), /select multiple options, stack the checkboxes in one column, 14px apart/);
  assert.match(textFrom(answer, '/atlas/tickbox'), /Start each checkbox label with a noun/);
  assert.match(answer.message, /do not mention: .*hobbies/, 'what no page mentions is still said');

  // The question itself can be all filler words.
  const plain = await ask(client, 'Our newsletter page has six topics and subscribers may choose several. What should we use?');
  assert.match(textFrom(plain, '/atlas/tickbox'), /select multiple options/);

  // Only the scene may go unmentioned. If no page has what is asked for, a familiar scene is not an answer.
  const other = await ask(client, 'Our onboarding flow lets guests tick several hobbies out of twelve choices. Which vibration goes with it?');
  assert.equal(other.count, 0, JSON.stringify(headings(other)));
  assert.match(other.message, /Insufficient evidence/);
});

test('names in a list and a passing mention are not evidence; an icon question still finds the icons', async (t) => {
  const client = await connect(t, '/atlas/');
  const chime = await ask(client, 'When an upload fails, our kiosk plays a chime. Which chime should it be, and how loud?');
  assert.equal(chime.count, 0, JSON.stringify(chime.sections));
  assert.match(chime.message, /Insufficient evidence: 6 pages/);

  const icon = await ask(client, 'Which icon should we use for a failed upload, and what size should it be?');
  assert.deepEqual(cited(icon), ['/atlas/icons/names', '/atlas/icons/sizes']);
  assert.match(textFrom(icon, '/atlas/icons/sizes'), /18px beside text/);
  assert.match(textFrom(icon, '/atlas/icons/names'), /Connection failed[^]*Upload/);

  // Guidance about the thing asked for is found, also when the scene is the same.
  const volume = await ask(await connect(t, '/platforms/'), 'When an upload fails, our kiosk plays a chime. How loud should the chime be, and at what volume?');
  assert.match(textFrom(volume, '/platforms/sound'), /Play the chime at half volume/);
});

test('a word found only as a name in a list is said not to be covered, and the name can still be looked up', async (t) => {
  const client = await connect(t, '/mailroom/');
  const onlyNamed = /only as names in a list: retry\. .*does not establish it/;

  const partly = await ask(client, UPLOAD);
  assert.match(textFrom(partly, '/mailroom/parcel'), /error on that file's own row, 6px below its name/);
  assert.match(textFrom(partly, '/mailroom/parcel'), /at most 12 words, then names the next step/);
  assert.match(partly.message ?? '', onlyNamed);
  // Asking for an icon as well does not make its name an instruction.
  assert.match((await ask(client, 'Which icon marks a failed file upload, and how can the user retry?')).message ?? '', onlyNamed);

  const icon = await ask(client, 'Is there a "Retry failed" icon?');
  assert.deepEqual(cited(icon), ['/mailroom/icons']);
  assert.match(textFrom(icon, '/mailroom/icons'), /Retry failed/);

  // The same icon is listed here too, but the guide says how to retry.
  const guided = await ask(await connect(t, '/mailroom-guided/'), UPLOAD);
  assert.match(textFrom(guided, '/mailroom-guided/parcel'), /own row, 6px[^]*at most 12 words[^]*retry 3 times without choosing the file again/);
  assert.doesNotMatch(guided.message ?? '', /retry/);
});

test('a passage that uses the words of a component name apart answers a question; one with only some of them does not', async (t) => {
  const client = await connect(t, '/parcels/');
  const answer = await ask(client, UPLOAD);
  assert.ok(cited(answer).includes('/parcels/parcel'), answer.message);
  assert.match(textFrom(answer, '/parcels/parcel'), /When a file fails to upload, show the error on that file's own row, 6px[^]*at most 12 words/);
  assert.ok(!cited(answer).includes('/parcels/shelf'), 'a page that only mentions files');
  assert.match(answer.message, /No page read names file upload/, 'whether the passage is about that component is left open');
  assert.match(answer.message, /only as names in a list: retry\./);

  // Asked for as a component, it must be named.
  const component = await ask(client, UPLOAD, { component: 'File upload' });
  assert.equal(component.count, 0);
  assert.match(component.message, /No page read mentions file upload\. .*Insufficient evidence/i);

  const files = await ask(await connect(t, '/ledgers/'), UPLOAD);
  assert.equal(files.count, 0, JSON.stringify(files.sections));
  assert.match(files.message, /No page read mentions file upload/);

  const couriers = await connect(t, '/couriers/');
  const ios = await ask(couriers, UPLOAD, { platform: 'ios' });
  assert.deepEqual(cited(ios), ['/couriers/ios/parcel']);
  assert.match(textFrom(ios, '/couriers/ios/parcel'), /show the error 8pt below its name/);
  assert.doesNotMatch(ios.message, /I couldn’t find/);
  const android = await ask(couriers, UPLOAD, { platform: 'android' });
  assert.equal(android.count, 0, JSON.stringify(android.sections));
  assert.deepEqual([android.sections, android.sources], [[], []]);
  assert.ok(android.message.includes('I couldn’t find Android guidance in the pages checked.'), android.message);
  assert.doesNotMatch(android.message, /iOS/);
});

test('coverage is stated as it was: every page read, stopped at the page limit, or out of time', async (t) => {
  const whole = await ask(await connect(t, '/teams/quillhaven/'), UNCOVERED);
  assert.equal(whole.searched.stoppedBy, undefined);
  assert.equal(whole.searched.pagesNotRead, 0);
  assert.match(whole.message, /every page found was read or tried/);

  const limited = await ask(await connect(t, '/endless/'), UNCOVERED);
  const { pagesFound, pagesRead, pagesNotRead, stoppedBy } = limited.searched;
  assert.equal(stoppedBy, 'page limit');
  assert.equal(pagesRead.length, 25);
  assert.equal(pagesNotRead, pagesFound - 25);
  assert.match(limited.message, new RegExp(`${pagesNotRead} more pages were found but not read.*limit of 25`));
  assert.match(limited.message, /may still cover it/);
  assert.doesNotMatch(limited.message, /every page found was read/);
  assert.doesNotMatch(limited.message, /I couldn’t find/, 'no platform was asked about');
  // For a platform too: what was not found comes first, then that pages were left.
  const onAndroid = await ask(await connect(t, '/endless/'), UNCOVERED, { platform: 'android' });
  assert.equal(onAndroid.count, 0);
  assert.equal(onAndroid.searched.stoppedBy, 'page limit');
  assert.match(onAndroid.message, /I couldn’t find Android guidance in the pages checked\. .*\d+ more pages were found but not read: the limit of 25 pages/);
  // Also when something was found: the best answer may be on a page that was not read.
  assert.match((await ask(await connect(t, '/endless/'), 'What is the button rule?')).message, /limit of 25/);

  // The real limit is 40 seconds. Two are enough here: the entry and four pages, but not all nine.
  const code = `import { DocsSite } from ${JSON.stringify(new URL('../dist/guidance/docsSite.js', import.meta.url).href)};
    import { askDocsSite } from ${JSON.stringify(new URL('../dist/guidance/docsAnswer.js', import.meta.url).href)};
    console.log(JSON.stringify(await askDocsSite({ query: ${JSON.stringify(UNCOVERED)} }, new DocsSite(process.argv[1], 2000))));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, `${site.base}/slow/`], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: site.cert },
  });
  const late = JSON.parse(stdout);
  assert.equal(late.searched.stoppedBy, 'time limit');
  assert.equal(late.searched.pagesRead.length, 5);
  assert.equal(late.searched.pagesNotRead, 5);
  assert.match(late.message, /5 more pages were found but not read.*time limit/);
  assert.doesNotMatch(late.message, /Could not read/, 'a page cut off by the limit did not fail');
});

test('a site without end is read up to a limit, and the rest is named', async (t) => {
  const client = await connect(t, '/endless/');
  const answer = await ask(client, 'What is the button rule?');
  assert.ok(answer.searched.pagesRead.length <= 25);
  assert.ok(site.requests.length <= 30, `${site.requests.length} requests`);
  assert.ok(answer.searched.pagesFound > 100);
  assert.ok(answer.notRead.length > 0 && answer.notRead.length <= 20);
  assert.match(answer.message, /more pages were found but not read/);
});

test('a site drawn entirely by scripts is found and read', async (t) => {
  const answer = await ask(await connect(t, '/drawn/'), 'How long before a tooltip opens?');
  assert.deepEqual(cited(answer), ['/drawn/tooltip']);
  assert.match(answer.sections[0].excerpt, /Wait 317ms/);
});

test('scripts cannot take the reader out of the docs', async (t) => {
  const answer = await ask(await connect(t, '/escape/'), 'What does the tooltip page try?');
  assert.deepEqual(cited(answer), ['/escape/']);
  assert.ok(!site.requests.includes('/careers/story'));
  assert.deepEqual(site.otherRequests, []);
});

test('a page only the sitemap knows is found; the sitemap\'s other addresses are held to the scope', async (t) => {
  const answer = await ask(await connect(t, '/mapped/'), 'How long before a tooltip opens?');
  assert.match(answer.sections[0].excerpt, /Wait 421ms/);
  assert.ok(!site.requests.includes('/careers/'));
  assert.deepEqual(site.otherRequests, []);
});

test('a platform question uses that platform\'s page, and another platform is never a substitute', async (t) => {
  const client = await connect(t, '/platforms/');
  const question = 'Where does the main button go?';
  const ios = await ask(client, 'Where does the main button go on iOS?');
  assert.deepEqual(cited(ios), ['/platforms/ios/button']);
  assert.match(textFrom(ios, '/platforms/ios/button'), /top right corner, 11pt from the edge/);
  assert.deepEqual(cited(await ask(client, question, { platform: 'Android' })), ['/platforms/android/button']);

  const neither = await ask(client, question, { platform: 'macOS' });
  assert.equal(neither.count, 0);
  assert.deepEqual([neither.sections, neither.sources], [[], []]);
  assert.ok(neither.message.includes('I couldn’t find macOS guidance in the pages checked.'), neither.message);
  assert.doesNotMatch(neither.message, /iOS|Android/);

  const both = await ask(client, question);
  assert.equal(both.sources.length, 2);
  assert.match(both.message, /different platforms \(iOS, Android\)/);

  // A page that names no platform may apply, but does not claim to be about iOS.
  const neutral = await ask(client, 'What volume should the chime play at?', { platform: 'ios' });
  assert.deepEqual(cited(neutral), ['/platforms/sound']);
  assert.match(neutral.message, /do not say which platform/);
});

test('a login says that signing in is needed; a private page does not hide the public ones', async (t) => {
  await Promise.all(
    ['/private/', '/form/', '/unauthorized/', '/drawn-form/', '/drawn-login/'].map(async (docs) => {
      const answer = await ask(await connect(t, docs), 'How long before a tooltip opens?');
      assert.equal(typeof answer, 'string', docs);
      assert.match(answer, /needs signing in\. Reading documentation behind a login is not supported yet/, docs);
    }),
  );
  const partly = await connect(t, '/partly/');
  const shut = await ask(partly, 'How long before a tooltip opens?');
  assert.equal(shut.count, 0);
  assert.match(shut.message, /\/partly\/tooltip needs signing in/);
  assert.match((await ask(partly, 'How round are button corners?')).sections[0].excerpt, /5px/);
});

test('an entry that redirects out of its own scope is not followed, and the message says what to set', async (t) => {
  const answer = await ask(await connect(t, '/elsewhere/'), 'How tall is a button?');
  assert.match(answer, /redirected to https:\S+\/teams\/, which is outside the docs scope.*set DESIGN_DOCS_URL to https:\S+\/teams\//);
  assert.ok(!site.requests.includes('/teams/'));
});

test('without a browser, static pages still answer, and what is missing is said with the step that fixes it', async (t) => {
  const client = await connect(t, '/teams/quillhaven/', { node: ['--import', noBrowser] });
  assert.match((await ask(client, SELECTION)).sections[0].excerpt, /Show at most 9/);
  // The deletion pattern is linked only by a script, so it cannot be found; nothing may pretend otherwise.
  const deletion = await ask(client, DELETION);
  assert.doesNotMatch(JSON.stringify(deletion), /4 seconds|doorway/);
  const none = await ask(client, UNCOVERED);
  assert.match(none.message, /JavaScript could not be read in full.*npx -y playwright-core@\S+ install chromium-headless-shell/);
});

test('the install command names the version this package uses', async () => {
  const { INSTALL_BROWSER } = await import('../dist/guidance/render.js');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(INSTALL_BROWSER.includes(`playwright-core@${pkg.dependencies['playwright-core']} `), INSTALL_BROWSER);
});

test('one guidance source is active at a time, and the server says which', async (t) => {
  const page = `${site.base}/pieces/button`;
  const describe = async (client) => (await client.listTools()).tools.find((x) => x.name === 'get_design_guidance');

  // The exact page wins over the site: adding DESIGN_DOCS_URL never changes what an existing setup reads.
  const exact = await connect(t, '/', { env: { DESIGN_GUIDANCE_PAGE_URL: page } });
  assert.deepEqual((await ask(exact, 'How tall is a button?')).sources, [{ url: page, title: 'Button' }]);
  assert.deepEqual(site.requests, ['/pieces/button']);
  assert.match(exact.log(), /Guidance comes from DESIGN_GUIDANCE_PAGE_URL\. Set but not used: DESIGN_DOCS_URL\./);
  assert.match((await describe(exact)).description, /DESIGN_DOCS_URL is also set but not used/);

  // An empty page setting counts as not set.
  const docs = await connect(t, '/teams/quillhaven/', { env: { DESIGN_GUIDANCE_PAGE_URL: '' } });
  assert.deepEqual((await describe(docs)).inputSchema.required, ['query']);
  assert.deepEqual(cited(await ask(docs, 'How tall is a button?')), ['/teams/quillhaven/pieces/button']);
  assert.doesNotMatch(docs.log(), /not used/);

  // The variable wins over the config file, as for the other sources.
  const withFile = await mkdtemp(path.join(project, 'app-'));
  await writeFile(
    path.join(withFile, 'design-system.json'),
    JSON.stringify({ guidance: [{ component: 'button', platform: 'web', url: `${site.base}/platforms/sound` }] }),
  );
  const overFile = await connect(t, '/teams/quillhaven/', { cwd: withFile });
  assert.deepEqual(cited(await ask(overFile, 'How tall is a button?')), ['/teams/quillhaven/pieces/button']);

  // A catalog flag wins over both variables, and keeps its lookup by component and platform.
  const flag = await connect(t, '/', { env: { DESIGN_GUIDANCE_PAGE_URL: page }, flags: ['--guidance-url', `${site.base}/guidance.json`] });
  assert.deepEqual((await describe(flag)).inputSchema.required, ['component', 'platform']);
  assert.match(flag.log(), /Guidance comes from --guidance-url\. Set but not used: DESIGN_GUIDANCE_PAGE_URL, DESIGN_DOCS_URL\./);
});

test('a bad DESIGN_DOCS_URL stops the server and is named, and a query value is never repeated', async (t) => {
  await assert.rejects(connect(t, undefined, { env: { DESIGN_DOCS_URL: 'http://design.example.com' } }));
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(process.execPath, [serverJs], {
    input: '', encoding: 'utf8', env: { PATH: process.env.PATH, DESIGN_DOCS_URL: 'http://design.example.com/?k=s3cret' },
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /DESIGN_DOCS_URL must be an absolute https:\/\/ URL/);
  const signed = await connect(t, '/platforms/?k=s3cret');
  const answer = await ask(signed, 'Where does the main button go on iOS?');
  assert.equal(answer.count, 1);
  const prompt = await signed.getPrompt({ name: 'review_figma_frame', arguments: { figma_url: 'https://www.figma.com/design/x' } });
  assert.match(prompt.messages[0].content.text, /the documentation site at https:/);
  assert.doesNotMatch(JSON.stringify([answer, prompt, signed.log(), run.stderr]), /s3cret/);
});
