// Quillhaven, a fictional design system, served over HTTPS from this computer. Its rules were made up for
// these tests, so an answer that states them can only have come from reading these pages.
//
// Two things exist only after JavaScript runs: the navigation link to the "Parting with data" pattern, and
// that pattern's "Last step" section. Neither is in any page's HTML.
//
//   node test/support/quillhaven.mjs [port]   serves it by hand and logs each request
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HTML = 'text/html; charset=utf-8';

/** The site under one path: "" for a whole host, "/teams/quillhaven" for a docs section of a larger site. */
function quillhaven(at, otherSite) {
  const page = (title, main, scripts = '') => `<!doctype html><html lang="en"><head><title>${title} | Quillhaven</title></head><body>
<header><a href="${at}/">Quillhaven</a></header>
<nav id="menu"><ul><li><a href="${at}/pieces/button">Button</a></li><li><a href="${at}/pieces/checkbox">Checkbox</a></li>
<li><a href="${at}/pieces/switch">Switch</a></li><li><a href="${at}/posters">Printed posters</a></li></ul></nav>
<main>${main}</main><footer>${at && '<a href="/careers/">Careers</a>'} <a href="${otherSite}/tracker">Issue tracker</a></footer>
<script src="${at}/menu.js"></script>${scripts}</body></html>`;
  return {
    [`${at}/`]: [HTML, page('Welcome', `<h1>Quillhaven</h1><p>How we build the Quillhaven apps.</p><p><a href="${at}/moved-away">Our story</a></p>`)],
    [`${at}/menu.js`]: ['text/javascript', `
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = ${JSON.stringify(at)} + ['', 'habits', 'parting-with-data'].join('/');
      link.textContent = 'Parting with data';
      item.append(link);
      document.querySelector('#menu ul').append(item);`],
    [`${at}/habits/parting-with-data`]: [HTML, page('Parting with data', `<h1>Parting with data</h1>
<p>Follow this whenever someone removes something they cannot get back, such as an account, a workspace or an archive. It always takes two steps.</p>
<h2>First step: the doorway</h2>
<p>The first action only opens the door, so keep it calm. Use the Slate button, place it last on the settings page under the heading Leaving, and end its label with an ellipsis: Delete account…</p>
<div id="last"></div>
<h2>Afterwards</h2><p>Send a farewell email with a receipt number.</p>`, `<script src="${at}/last-step.js"></script>`)],
    [`${at}/last-step.js`]: ['text/javascript', `fetch(${JSON.stringify(at)} + '/last-step.json').then((r) => r.json()).then((parts) => {
      document.querySelector('#last').innerHTML = parts.join('');
    });`],
    [`${at}/last-step.json`]: ['application/json', JSON.stringify([
      '<h2>Last step: the farewell sheet</h2>',
      '<p>Ask for the final confirmation in a farewell sheet. Have the person type the account nickname, keep the Ember button locked for 4 seconds, ',
      'and put Keep my account to its left with the focus on it.</p>',
    ])],
    [`${at}/pieces/button`]: [HTML, page('Button', `<h1>Button</h1><p>A button does something now. A link goes somewhere.</p>
<h2>Slate</h2><p>Slate is the everyday button. Use it for any action that can be undone or that only opens another step.</p>
<h2>Ember</h2><p>Ember marks the one press that destroys data. Allow a single Ember button per sheet, never on a page, and write the full consequence on it, such as Delete account and 12 drafts.</p>
<h2>Measurements</h2><p>Buttons are 44px tall with 18px of padding at each end.</p>
<h2>Recent changes</h2><table><tr><th>Date</th><th>Changed</th></tr>
<tr><td>May 2031</td><td>Darkened the Ember button color, so destroying data never relies on color alone.</td></tr></table>
<p><a href="${at}/pieces/button/log">Button change history</a></p>`)],
    [`${at}/pieces/button/log`]: [HTML, page('Button change history', `<h1>Button change history</h1><table><tr><th>Date</th><th>Changed</th></tr>
<tr><td>May 2031</td><td>Darkened the Ember button color, so destroying data never relies on color alone.</td></tr>
<tr><td>Jan 2030</td><td>Renamed the Coal button to Slate.</td></tr></table>`)],
    [`${at}/pieces/checkbox`]: [HTML, page('Checkbox', `<h1>Checkbox</h1>
<h2>When it fits</h2><p>Reach for it when people may choose any number of items from a list, including none. Show at most 9; for longer lists, add a filter above them.</p>
<h2>Order</h2><p>Sort the items by how often they are chosen, never by alphabet.</p>`)],
    [`${at}/pieces/switch`]: [HTML, page('Switch', `<h1>Switch</h1><p>A switch turns one thing on or off, and takes effect at once. It never needs a Save button.</p>`)],
    [`${at}/posters`]: [HTML, page('Printed posters', `<h1>Printed posters</h1><p>Posters for the office use A2 paper with a 30mm border. Order them from the print room by Thursday.</p>`)],
    // In scope by its address, but it leads out of it.
    [`${at}/moved-away`]: [302, at ? '/careers/story' : `${otherSite}/story`],
  };
}

const text = (title, body, head = '') => [HTML, `<!doctype html><html><head><title>${title}</title>${head}</head><body><main><h1>${title}</h1>${body}</main></body></html>`];

/** Names only. Two of them can hold two words of a question without having anything to do with it. */
const ICON_NAMES = ['Archive', 'Arrow down', 'Arrow up', 'Bell', 'Bookmark', 'Bridge', 'Camera', 'Compass', 'Connection failed', 'Door', 'Feather', 'Folder', 'Harbor', 'Kettle', 'Lantern', 'Ledger', 'Mountain', 'Pause', 'Play', 'Play next', 'Retry', 'River', 'Scissors', 'Upload', 'Upload queue', 'Window'];

/** Says where the message about a failed file goes and what it says. "Retry failed" is only the name of an icon, unless `more` adds guidance. */
const mailroom = (at, { more = '', name = 'File upload', intro = "A file upload adds someone's files to a letter." } = {}) => ({
  [`${at}/`]: text('Mailroom', `<p>Our parts.</p><a href="${at}/parcel">${name}</a><a href="${at}/icons">Icons</a><a href="${at}/sheet">Sheet</a>`),
  [`${at}/parcel`]: text(name, `<p>${intro}</p>
    <h2>Placement</h2><p>When a file fails to upload, show the error on that file's own row, 6px below its name.</p>
    <h2>Wording</h2><p>An upload error message says what went wrong in at most 12 words, then names the next step.</p>${more}`),
  [`${at}/icons`]: text('Icons', `<h2>Operations</h2><ul>${[...ICON_NAMES.filter((n) => n !== 'Retry'), 'Retry failed'].map((n) => `<li>${n}</li>`).join('')}</ul>`),
  [`${at}/sheet`]: text('Sheet', '<p>A sheet slides over the page. Close it with Escape.</p>'),
});

/** Other sites on the same host: neighbors that must stay unread, and docs with a problem or a special shape. */
function neighbors(otherSite) {
  const loginForm = '<form><input type="email"><input type="password"></form>';
  return {
    '/careers/': text('Careers', '<p>Delete account button confirmation: a trap for a reader that leaves the docs.</p>'),
    '/careers/story': text('Our story', '<p>Delete account button confirmation: a trap for a reader that follows redirects anywhere.</p>'),
    '/teams/': text('All teams', '<p>Delete account button confirmation: a trap above the docs path.</p>'),
    '/teams/quillhaven-old/': text('Old handbook', '<p>Delete account button confirmation: a trap whose path only starts like the docs path.</p>'),

    // One button per platform, plus a page for neither.
    '/platforms/': text('Platforms', '<p>Pick yours.</p><a href="/platforms/ios/button">Button</a><a href="/platforms/android/button">Button</a><a href="/platforms/sound">Sound</a>'),
    '/platforms/ios/button': text('Button', '<h2>Placement</h2><p>Put the main button in the top right corner, 11pt from the edge.</p>'),
    '/platforms/android/button': text('Button', '<h2>Placement</h2><p>Put the main button at the bottom, 23dp above the edge.</p>'),
    '/platforms/sound': text('Sound', '<h2>Volume</h2><p>Play the chime at half volume.</p>'),

    // A choice described in other words than a question would use, a long list of icon names, and a page that
    // mentions a chime and loudness without saying anything about either.
    '/atlas/': text('Atlas', '<p>Our parts.</p><a href="/atlas/tickbox">Checkbox</a><a href="/atlas/icons/names">Icon names</a><a href="/atlas/icons/sizes">Icon sizes</a><a href="/atlas/everyone">Designing for everyone</a><a href="/atlas/sheet">Sheet</a>'),
    '/atlas/tickbox': text('Checkbox', `<p>Checkboxes stand in a group.</p><h2>Layout</h2><p>When someone can select multiple options, stack the checkboxes in one column, 14px apart. Past 11 options, split them in two groups.</p>
      <h2>Wording</h2><p>Start each checkbox label with a noun.</p><h2>Color</h2><p>A ticked box is teal.</p>`),
    '/atlas/icons/names': text('Icon names', `<h2>Everyday</h2><ul>${ICON_NAMES.map((n) => `<li>${n}</li>`).join('')}</ul>`),
    '/atlas/icons/sizes': text('Icon sizes', '<p>Draw an icon at a size of 18px beside text and 26px on its own. Pair a failure icon with words.</p>'),
    '/atlas/everyone': text('Designing for everyone', '<h2>Why it helps</h2><p>Captions help all of us. Think of a loud train, or a library where a chime would disturb others.</p>'),
    '/atlas/sheet': text('Sheet', '<p>A sheet slides over the page. Close it with Escape.</p>'),

    ...mailroom('/mailroom'),
    ...mailroom('/mailroom-guided', { more: '<h2>Second attempt</h2><p>Put a Resend link on the row. Let people retry 3 times without choosing the file again.</p>' }),
    // The same guidance where no page has the words "file upload" together, beside a page that only mentions files.
    ...mailroom('/parcels', { name: 'File parcel', intro: 'A parcel holds the files someone sends. <a href="/parcels/shelf">Shelf</a>' }),
    '/parcels/shelf': text('Shelf', '<p>Keep each file on the shelf for 7 years.</p>'),
    // Files and errors, but nothing about uploading.
    '/ledgers/': text('Ledgers', '<p>Our parts.</p><a href="/ledgers/shelf">Shelf</a>'),
    '/ledgers/shelf': text('Shelf', '<p>When a file fails its yearly check, show an error stamp on its cover.</p>'),
    // One platform says what to do; the other only mentions files.
    '/couriers/': text('Couriers', '<p>Pick yours.</p><a href="/couriers/ios/parcel">Parcel</a><a href="/couriers/android/parcel">Parcel</a>'),
    '/couriers/ios/parcel': text('Parcel', '<h2>Trouble</h2><p>When a file fails to upload, show the error 8pt below its name.</p>'),
    '/couriers/android/parcel': text('Parcel', '<h2>Trouble</h2><p>When a file fails its yearly check, show an error stamp.</p>'),

    // Everything, links and text, is drawn by scripts. Its first page also redirects with one.
    '/drawn/': [HTML, '<!doctype html><title>Drawn</title><div id="app"></div><script>location.replace("/drawn/start")</script>'],
    '/drawn/start': [HTML, `<!doctype html><title>Drawn</title><div id="app"></div><script>setTimeout(() => {
      document.querySelector('#app').innerHTML = '<main><h1>Drawn</h1><a href="/drawn/' + 'tooltip">Tooltip</a></main>'; }, 300)</script>`],
    '/drawn/tooltip': [HTML, `<!doctype html><title>Drawn</title><div id="app"></div><script>
      document.querySelector('#app').innerHTML = '<main><h1>Tooltip</h1><h2>Delay</h2><p>Wait ' + (300 + 17) + 'ms before a tooltip opens.</p></main>'; </script>`],
    // Scripts that try to take the browser elsewhere.
    '/escape/': text('Escape', '<p>This tooltip page tries to leave for somewhere else.</p>',
      `<script>addEventListener('load', () => { location.href = '/careers/story'; window.open('${otherSite}/tracker'); })</script>`),

    // Only the sitemap knows the page.
    '/mapped/': text('Mapped', '<p>Welcome to a design system without any menu.</p>'),
    '/mapped/sitemap.xml': ['application/xml', '<?xml version="1.0"?><urlset><url><loc>BASE/mapped/tooltip</loc></url><url><loc>BASE/careers/</loc></url><url><loc>OTHER/tracker</loc></url></urlset>'],
    '/mapped/tooltip': text('Tooltip', '<h2>Delay</h2><p>Wait 421ms before a tooltip opens.</p>'),

    '/private/': [302, '/login?next=/private/'],
    '/login': text('Staff sign in', loginForm),
    '/form/': text('Staff only', loginForm),
    '/drawn-form/': [HTML, `<!doctype html><title>Staff</title><div id="app"></div><script>document.querySelector('#app').innerHTML = '<main><h1>Staff only</h1>${loginForm}</main>'</script>`],
    '/drawn-login/': [HTML, '<!doctype html><title>Staff</title><div id="app"></div><script>location.href = "/login"</script>'],
    '/partly/': text('Partly private', '<p>A design system with one private page.</p><a href="/partly/tooltip">Tooltip</a><a href="/partly/button">Button</a>'),
    '/partly/tooltip': [302, '/login'],
    '/partly/button': text('Button', '<h2>Shape</h2><p>Round button corners by 5px.</p>'),
    '/elsewhere/': [302, '/teams/'],
    '/slow/': text('Slow', `<p>A design system on a slow server.</p>${Array.from({ length: 9 }, (_, i) => `<a href="/slow/${i}">Part ${i}</a>`).join('')}`),
  };
}

/** A page that answers late, so that a question can run out of time. */
const SLOW_MS = 1_500;

/** Pages that link to more pages without end. */
function endless(pathname) {
  const n = /^\/endless\/(\d*)$/.exec(pathname)?.[1];
  if (n === undefined) return undefined;
  const links = Array.from({ length: 12 }, (_, i) => `<a href="/endless/${Number(n || 0) * 12 + i + 1}">Button ${Number(n || 0) * 12 + i + 1}</a>`);
  return text(`Button ${n}`, `<p>Button rule ${n}: leave ${n || 0} pixels around it.</p>${links.join('')}`);
}

/** Starts the site and a second one on another port, which nothing may contact. */
export async function startQuillhaven({ port = 0, log } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ds-mcp-quillhaven-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
  ], { stdio: 'ignore' });
  const tls = { key: await readFile(key), cert: await readFile(cert) };
  const requests = [];
  const otherRequests = [];
  const listen = async (handler, at) => {
    const server = https.createServer(tls, handler);
    await new Promise((resolve, reject) => server.once('error', reject).listen(at, '127.0.0.1', resolve));
    return server;
  };
  const other = await listen((req, res) => {
    otherRequests.push(req.url);
    res.writeHead(200, { 'content-type': HTML }).end('<main><h1>Tracker</h1><p>Delete account button confirmation trap on another site.</p></main>');
  }, 0);
  const otherSite = `https://localhost:${other.address().port}`;
  let base;
  const routes = { ...quillhaven('', otherSite), ...quillhaven('/teams/quillhaven', otherSite), ...neighbors(otherSite) };
  const server = await listen((req, res) => {
    const { pathname } = new URL(req.url, 'https://localhost');
    requests.push(pathname);
    log?.(`${req.method} ${req.url}`);
    if (pathname === '/unauthorized/') return void res.writeHead(401, { 'content-type': HTML }).end('no');
    const [type, body] = routes[pathname] ?? endless(pathname) ?? (/^\/slow\/\d$/.test(pathname) ? [HTML, ''] : []);
    // As web servers do for a folder.
    if (type === undefined && routes[`${pathname}/`]) return void res.writeHead(301, { location: `${pathname}/` }).end();
    if (type === undefined) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    if (/^\/slow\/./.test(pathname)) return void setTimeout(() => res.writeHead(200, { 'content-type': HTML }).end(text(`Part ${pathname.at(-1)}`, '<p>A part of a slow site.</p>')[1]), SLOW_MS);
    if (typeof type === 'number') return void res.writeHead(type, { location: body }).end();
    res.writeHead(200, { 'content-type': type }).end(type === 'application/xml' ? body.replaceAll('BASE', base).replaceAll('OTHER', otherSite) : body);
  }, port);
  base = `https://localhost:${server.address().port}`;
  return {
    base,
    cert,
    requests,
    otherRequests,
    close: async () => {
      for (const s of [server, other]) {
        s.closeAllConnections();
        await new Promise((resolve) => s.close(resolve));
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const site = await startQuillhaven({ port: Number(process.argv[2] ?? 0), log: (line) => console.log(line) });
  console.log(`Quillhaven is at ${site.base}/ and ${site.base}/teams/quillhaven/\nNODE_EXTRA_CA_CERTS=${site.cert}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void site.close().then(() => process.exit(0)));
}
