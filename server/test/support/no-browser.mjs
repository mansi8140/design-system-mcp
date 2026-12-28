// Preloaded into the server to stand for a computer without Chrome, Edge or a Playwright browser.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const isBrowser = (file) => /chrome|chromium|msedge|microsoft edge/i.test(String(file)) && !/node_modules/.test(String(file));
const { accessSync, existsSync } = fs;
fs.accessSync = (file, ...rest) => {
  if (isBrowser(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
  return accessSync(file, ...rest);
};
fs.existsSync = (file) => !isBrowser(file) && existsSync(file);
syncBuiltinESMExports();
