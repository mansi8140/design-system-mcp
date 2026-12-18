// Vercel's entry to the hosted demo. vercel.json builds dist/ first and sends every path here.
import { createDemoHandler, publicOrigin } from '../dist/demo/app.js';

const { PUBLIC_BASE_URL, VERCEL_ENV, VERCEL_PROJECT_PRODUCTION_URL, VERCEL_URL } = process.env;

/** The address in the MCP URL and citations: the production domain, or a preview's own URL. Vercel sets both. */
function baseUrl() {
  if (PUBLIC_BASE_URL) return publicOrigin(PUBLIC_BASE_URL, 'PUBLIC_BASE_URL');
  const host = VERCEL_ENV === 'production' ? VERCEL_PROJECT_PRODUCTION_URL : VERCEL_URL;
  if (!host) {
    throw new Error('No public address. Enable access to System Environment Variables in the Vercel project, or set PUBLIC_BASE_URL.');
  }
  return publicOrigin(`https://${host}`, 'The Vercel domain');
}

const origin = baseUrl();
export default createDemoHandler({ baseUrl: () => origin });
