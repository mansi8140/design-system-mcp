import { readFile } from 'node:fs/promises';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { BundledGuidance } from '../guidance/guidance.js';
import { PACKAGE_VERSION } from '../server.js';
import { registerGuidanceTool, registerTools } from '../tools.js';
import { BUNDLED_SOURCES, loadProjectsConfig, NotPreparedError, PROJECTS_CONFIG, PROJECTS_DIR, projectSource } from './projects.js';

/** The demo's web pages and their assets. Sits next to dist/. */
export const PAGES_DIR = fileURLToPath(new URL('../../demo', import.meta.url));

/** Largest request accepted at an MCP endpoint. A question is well under 1 KB. */
const MAX_BODY = 64 * 1024;

const GUIDE_PATH = '/guides/button';

/** A project's endpoint. The id is only compared with the ids in the config. */
const PROJECT_MCP = /^\/projects\/([^/]+)\/mcp$/;

const HTML = 'text/html; charset=utf-8';

/** The only files served, by path. No part of a request is ever used as a file path. */
const FILES = new Map([
  ['/', { file: 'index.html', type: HTML }],
  ['/setup', { file: 'setup.html', type: HTML }],
  ['/projects', { file: 'projects.html', type: HTML }],
  ...[...BUNDLED_SOURCES.guidance].map(([url, file]) => [url, { file, type: HTML }] as const),
  ...[...BUNDLED_SOURCES.tokens].map(([url, file]) => [url, { file, type: 'application/json; charset=utf-8' }] as const),
  ['/assets/site.css', { file: 'assets/site.css', type: 'text/css; charset=utf-8' }],
  ['/assets/copy.js', { file: 'assets/copy.js', type: 'text/javascript; charset=utf-8' }],
]);

export interface DemoOptions {
  /** Public origin of the service, without a trailing slash. Used for the MCP URL and for citations. */
  baseUrl: () => string;
  /** The pages, the projects' config and its sources. */
  pagesDir?: string;
  /** The projects' declarations, as prepare.ts wrote them. */
  projectsDir?: string;
}

interface Site {
  baseUrl: string;
  pagesDir: string;
  projectsDir: string;
}

/** An MCP server with one tool, get_design_guidance, that can only read the demo's own guide. */
function createDemoMcpServer({ baseUrl, pagesDir }: Site): McpServer {
  const guidance: BundledGuidance = {
    name: 'the Fernhollow demo',
    pages: [
      {
        component: 'button',
        platform: 'web',
        url: baseUrl + GUIDE_PATH,
        read: () => readFile(path.join(pagesDir, 'button.html'), 'utf8'),
      },
    ],
  };
  const server = new McpServer(
    { name: 'design-system-demo', version: PACKAGE_VERSION },
    {
      instructions:
        'Demo of a design-system server, using Fernhollow, a fictional design system. It has one guide: component ' +
        '"button" on platform "web". For questions about buttons, including warning or delete buttons, call ' +
        'get_design_guidance with those two values and the question as query. Answer from the excerpts and link the source.',
    },
  );
  registerGuidanceTool(server, guidance);
  return server;
}

/** An MCP server for one project in the config: the regular tools, with that project's sources */
async function createProjectMcpServer(id: string, site: Site): Promise<McpServer | { unknown: string[] }> {
  const config = await loadProjectsConfig(site.pagesDir);
  if (!Object.hasOwn(config.projects, id)) return { unknown: Object.keys(config.projects) };
  const source = await projectSource(config, id, { ...site, demoDir: site.pagesDir });
  const { displayName, componentLibraries } = config.projects[id];
  const server = new McpServer(
    { name: `${id}-design`, title: `${displayName} design system (demo)`, version: PACKAGE_VERSION },
    {
      instructions:
        `The design system of ${displayName}, a fictional project in the Fernhollow demo. Its component libraries are ` +
        `${componentLibraries.map((l) => `${l.package} ${l.version}`).join(' and ')}. These versions are set in the ` +
        "project's config; say so when you report one. Guidance and tokens are shared with the demo's other projects, but " +
        'components and props are not: answer component questions from this server only for this project. ' +
        `Guidance is available for: ${config.guidance.map((g) => `${g.component} on ${g.platform}`).join(', ')}. ` +
        'Cite the source of each answer.',
    },
  );
  registerTools(server, source);
  return server;
}

/** Reads and parses a JSON body. Returns an HTTP status and message when it is too large or not JSON. */
async function readJson(
  req: IncomingMessage & { body?: unknown },
): Promise<{ body: unknown } | { status: number; message: string }> {
  const tooLarge = { status: 413, message: 'Request body is too large' };
  const notJson = { status: 400, message: 'Request body is not valid JSON' };
  // Vercel may read the stream first and offer the parsed body as req.body, which throws if it isn't JSON.
  if ('body' in req) {
    if (Number(req.headers['content-length']) > MAX_BODY) return tooLarge;
    try {
      if (req.body !== undefined) return { body: req.body };
    } catch {
      return notJson;
    }
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Keep reading past the limit, without storing, so the client gets the answer instead of a reset connection.
    if (size <= MAX_BODY) chunks.push(chunk);
    else if (size > MAX_BODY * 16) break;
  }
  if (size > MAX_BODY) return tooLarge;
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return notJson;
  }
}

function sendRpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res
    .writeHead(status, { 'content-type': 'application/json', ...headers })
    .end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/** Stateless: every POST gets its own server and a plain JSON answer, so restarts and extra instances lose nothing. */
async function handleMcp(req: IncomingMessage, res: ServerResponse, server: McpServer): Promise<void> {
  if (req.method !== 'POST') return sendRpcError(res, 405, 'Method not allowed. Use POST.', { allow: 'POST' });
  const parsed = await readJson(req);
  if (!('body' in parsed)) return sendRpcError(res, parsed.status, parsed.message, { connection: 'close' });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => void server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, parsed.body);
}

async function handleProjectMcp(req: IncomingMessage, res: ServerResponse, id: string, site: Site): Promise<void> {
  let server;
  try {
    server = await createProjectMcpServer(id, site);
  } catch (err) {
    if (!(err instanceof NotPreparedError)) throw err;
    console.error(err.message);
    return sendRpcError(res, 503, err.message);
  }
  if ('unknown' in server) {
    return sendRpcError(res, 404, `Unknown project "${id}". Projects in this demo: ${server.unknown.join(', ')}.`);
  }
  return handleMcp(req, res, server);
}

const escapeHtml = (text: string): string => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Fills in a page's placeholders: the public address, and the projects' config as it is in Git. */
async function renderPage(html: string, { baseUrl, pagesDir }: Site): Promise<string> {
  const page = html.replaceAll('{{BASE_URL}}', baseUrl);
  if (!page.includes('{{PROJECTS_CONFIG}}')) return page;
  const config = await readFile(path.join(pagesDir, PROJECTS_CONFIG), 'utf8');
  return page.replaceAll('{{PROJECTS_CONFIG}}', () => escapeHtml(config.trim()));
}

async function handle(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  if (pathname === '/mcp') return handleMcp(req, res, createDemoMcpServer(site));
  const project = PROJECT_MCP.exec(pathname);
  if (project) return handleProjectMcp(req, res, project[1], site);

  const found = FILES.get(pathname);
  const text = { 'content-type': 'text/plain; charset=utf-8' };
  if (!found) return void res.writeHead(404, text).end('Not found');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return void res.writeHead(405, { ...text, allow: 'GET, HEAD' }).end('Method not allowed');
  }
  const body = await readFile(path.join(site.pagesDir, found.file));
  res
    .writeHead(200, { 'content-type': found.type, 'x-content-type-options': 'nosniff' })
    .end(found.type === HTML ? await renderPage(body.toString('utf8'), site) : body);
}

/**
 * The origin of a public address. It must be HTTPS; http is accepted for localhost only.
 * `name` is the setting it came from, as named in errors.
 */
export function publicOrigin(raw: string, name: string): string {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  const local = url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!url || !(url.protocol === 'https:' || local)) throw new Error(`${name} must be an https:// URL`);
  if (url.href !== `${url.origin}/`) throw new Error(`${name} must be an origin only, such as https://demo.example.com`);
  return url.origin;
}

/**
 * The hosted demo. Pages: landing at /, two projects at /projects, setup guide at /setup. Shared sources:
 * /guides/button and /tokens.json. MCP endpoints: /mcp, and /projects/<id>/mcp for each project in the config.
 */
export function createDemoHandler({ baseUrl, pagesDir = PAGES_DIR, projectsDir = PROJECTS_DIR }: DemoOptions): RequestListener {
  return (req, res) => {
    handle(req, res, { baseUrl: baseUrl(), pagesDir, projectsDir }).catch((err) => {
      console.error('Request failed:', err);
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('Something went wrong');
    });
  };
}
