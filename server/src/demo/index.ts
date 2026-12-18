import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDemoHandler, publicOrigin } from './app.js';

// Starts the demo as its own HTTP server, for local use (on Vercel, api/demo.js runs it). Two settings, both environment variables:
//   PORT             Port to listen on. Defaults to 3000.
//   PUBLIC_BASE_URL  Public origin, e.g. https://demo.example.com. Used for the MCP URL and
//                    citations. Without it the demo is local only: http://localhost:<port>.

function fail(message: string): never {
  console.error(`design-system demo: ${message}`);
  process.exit(2);
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail('PORT must be a port number');

let configured: string | undefined;
try {
  if (process.env.PUBLIC_BASE_URL) configured = publicOrigin(process.env.PUBLIC_BASE_URL, 'PUBLIC_BASE_URL');
} catch (err) {
  fail((err as Error).message);
}
if (!configured && process.env.NODE_ENV === 'production') {
  fail('set PUBLIC_BASE_URL to the public https:// address, so the MCP URL and citations point to it');
}

const localUrl = (): string => `http://localhost:${(app.address() as AddressInfo).port}`;
const app = createServer(createDemoHandler({ baseUrl: () => configured ?? localUrl() }));
app.on('error', (err) => fail(err.message));
// Reachable from other machines only once a public address is configured.
app.listen(port, configured ? '0.0.0.0' : '127.0.0.1', () => {
  console.error(`design-system demo running at ${localUrl()}${configured ? ` (public: ${configured})` : ''}`);
});
