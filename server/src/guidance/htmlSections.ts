import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The text under one heading of a page, in reading order. */
export interface PageSection {
  /** The heading and its parents, outermost first. Empty for text before the first heading. */
  path: string[];
  /** Paragraphs, lists, tables and code blocks. Consecutive list items form one block. */
  blocks: string[];
}

export interface Page {
  /** The first <h1> in the main content, else in the page, or null. */
  heading: string | null;
  /** The document's <title>, or null. */
  title: string | null;
  sections: PageSection[];
  hasPasswordField: boolean;
  /** Every link in the page, navigation and collapsed menus included. */
  links: PageLink[];
  /** The page's <base href>, which its links are relative to, or null. */
  base: string | null;
  /** True if the page has scripts that a browser would run. */
  hasScripts: boolean;
}

export interface PageLink {
  href: string;
  /** The link's text, else its aria-label or title. */
  text: string;
}

/** Never part of the guidance: navigation, code, controls and embedded media. */
const SKIPPED_TAGS = new Set([
  'nav', 'footer', 'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'video', 'audio', 'canvas',
  'button', 'input', 'select', 'textarea', 'dialog', 'head',
]);
const SKIPPED_ROLES = new Set(['navigation', 'contentinfo', 'search', 'menu', 'menubar', 'dialog']);

/** Elements that flow inside a line of text. Everything else starts a new block. */
const INLINE_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'img', 'ins',
  'kbd', 'label', 'mark', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup',
  'time', 'tt', 'u', 'var', 'wbr',
]);

/** Elements that mark their text as content, as opposed to loose text in a div. */
const CONTENT_TAGS = new Set(['p', 'li', 'dt', 'dd', 'blockquote', 'figcaption', 'summary']);

/** Custom elements (always hyphenated) flow with the text unless they contain blocks. */
const isInline = (el: Element): boolean => INLINE_TAGS.has(el.tagName) || el.tagName.includes('-');
const isElement = (node: Node): node is Element => 'tagName' in node;
const childrenOf = (node: Node): Node[] => ('childNodes' in node ? node.childNodes : []);
const attr = (el: Element, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;
const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim();

function headingLevel(el: Element): number | null {
  if (/^h[1-6]$/.test(el.tagName)) return Number(el.tagName[1]);
  return attr(el, 'role') === 'heading' ? Number(attr(el, 'aria-level')) || 2 : null;
}

function isSkipped(el: Element): boolean {
  const hidden = attr(el, 'hidden');
  return (
    SKIPPED_TAGS.has(el.tagName) ||
    SKIPPED_ROLES.has(attr(el, 'role') ?? '') ||
    attr(el, 'aria-hidden') === 'true' ||
    (hidden !== undefined && hidden !== 'until-found')
  );
}

/** All text in a node on one line. `inHeading` keeps buttons, which accordion headings wrap their text in. */
function lineOf(node: Node, inHeading = false): string {
  const text = (n: Node): string => {
    if (n.nodeName === '#text') return (n as DefaultTreeAdapterMap['textNode']).value;
    if (isElement(n)) {
      if (n.tagName === 'br') return ' ';
      if (n !== node && isSkipped(n) && !(inHeading && n.tagName === 'button')) return '';
    }
    const inner = childrenOf(n).map(text).join('');
    return isElement(n) && !isInline(n) ? ` ${inner} ` : inner;
  };
  return normalize(text(node));
}

function findAll(node: Node, test: (el: Element) => boolean): Element[] {
  return childrenOf(node).flatMap((child) => [
    ...(isElement(child) && test(child) ? [child] : []),
    ...findAll(child, test),
  ]);
}

/** The page's main content: <main>, else the longest <article>, else the whole body. */
function contentRoot(document: Node): Element | undefined {
  const longest = (els: Element[]) =>
    els.map((el) => ({ el, length: lineOf(el).length })).sort((a, b) => b.length - a.length)[0]?.el;
  return (
    longest(findAll(document, (el) => (el.tagName === 'main' || attr(el, 'role') === 'main') && !isSkipped(el))) ??
    longest(findAll(document, (el) => el.tagName === 'article' && !isSkipped(el))) ??
    findAll(document, (el) => el.tagName === 'body')[0]
  );
}

/**
 * Splits an HTML page into its headings and the text under each, in reading
 * order. Relies only on standard HTML elements and ARIA roles, never on one
 * site's class names. The page's scripts are not run.
 */
export function readPage(html: string): Page {
  const document = parse(html);
  const root = contentRoot(document);
  const sections: PageSection[] = [];
  let headings: { level: number; text: string }[] = [];
  let current: PageSection = { path: [], blocks: [] };
  sections.push(current);

  let line = '';
  /** True if the line has text outside links. Loose text that is only links is a menu or a link card. */
  let hasPlainText = false;
  /** List items being read, innermost last; each one's marker goes on its first line only. */
  const items: { marker: string; used: boolean }[] = [];
  let afterItem = false;

  const addBlock = (text: string, isItem: boolean) => {
    const last = current.blocks.length - 1;
    if (isItem && afterItem && last >= 0) current.blocks[last] += `\n${text}`;
    else current.blocks.push(text);
    afterItem = isItem;
  };

  const flush = (isContent: boolean) => {
    const text = normalize(line);
    const keep = text && (isContent || hasPlainText);
    line = '';
    hasPlainText = false;
    if (!keep) return;
    const item = items.at(-1);
    if (!item) return addBlock(text, false);
    const indent = '  '.repeat(items.length - 1);
    addBlock(`${indent}${item.used ? '  ' : item.marker}${text}`, true);
    item.used = true;
  };

  const walk = (node: Node, inContent: boolean, inLink: boolean): void => {
    if (node.nodeName === '#text') {
      const { value } = node as DefaultTreeAdapterMap['textNode'];
      line += value;
      if (!inLink && value.trim()) hasPlainText = true;
      return;
    }
    if (!isElement(node) || (node !== root && isSkipped(node))) return;
    // Without <main> or <article>, an <aside> is a sidebar; inside them it is usually a callout.
    if (node.tagName === 'aside' && root?.tagName === 'body') return;

    const level = headingLevel(node);
    if (level !== null) {
      flush(inContent);
      const text = lineOf(node, true);
      if (!text) return;
      headings = [...headings.filter((h) => h.level < level), { level, text }];
      current = { path: headings.map((h) => h.text), blocks: [] };
      sections.push(current);
      afterItem = false;
      return;
    }
    if (node.tagName === 'br') {
      line += ' ';
      return;
    }
    if (isInline(node)) {
      for (const child of childrenOf(node)) walk(child, inContent, inLink || node.tagName === 'a');
      return;
    }

    flush(inContent);
    if (node.tagName === 'pre') {
      const code = codeText(node).replace(/^\n+|\s+$/g, '');
      if (code) addBlock(code, false);
      return;
    }
    if (node.tagName === 'tr') {
      const cells = childrenOf(node).filter((c) => isElement(c) && /^t[dh]$/.test(c.tagName));
      const row = cells.map((c) => lineOf(c)).join(' | ');
      // Rows join like list items, so a table stays one block.
      if (/[^\s|]/.test(row)) addBlock(row, true);
      return;
    }
    const isItem = node.tagName === 'li';
    if (isItem) items.push({ marker: itemMarker(node), used: false });
    const content = inContent || CONTENT_TAGS.has(node.tagName);
    for (const child of childrenOf(node)) walk(child, content, inLink);
    flush(content);
    if (isItem) items.pop();
    // Two separate lists or tables are separate blocks.
    if (/^(ul|ol|table)$/.test(node.tagName) && !items.length) afterItem = false;
  };

  if (root) walk(root, false, false);
  const textOf = (within: Node | undefined, test: (el: Element) => boolean): string | null => {
    const found = within ? findAll(within, test)[0] : undefined;
    return (found && lineOf(found, true)) || null;
  };
  const isMainHeading = (el: Element) => headingLevel(el) === 1 && !isSkipped(el);
  return {
    heading: textOf(root, isMainHeading) ?? textOf(document, isMainHeading),
    title: textOf(findAll(document, (el) => el.tagName === 'head')[0], (el) => el.tagName === 'title'),
    sections: sections.filter((s) => s.blocks.length),
    hasPasswordField: findAll(document, (el) => el.tagName === 'input' && attr(el, 'type') === 'password').length > 0,
    links: findAll(document, (el) => el.tagName === 'a' && !!attr(el, 'href')).map((el) => ({
      href: attr(el, 'href')!,
      text: lineOf(el, true) || attr(el, 'aria-label') || attr(el, 'title') || '',
    })),
    base: findAll(document, (el) => el.tagName === 'base' && !!attr(el, 'href')).map((el) => attr(el, 'href')!)[0] ?? null,
    // A script with another type, such as application/json, only carries data.
    hasScripts: findAll(document, (el) => el.tagName === 'script').some((el) =>
      /^(?:|module|(?:text|application)\/(?:java|ecma)script)$/i.test((attr(el, 'type') ?? '').trim()),
    ),
  };
}

/** A code block's text with its line breaks. */
function codeText(node: Node): string {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
  if (isElement(node) && isSkipped(node)) return '';
  return isElement(node) && node.tagName === 'br' ? '\n' : childrenOf(node).map(codeText).join('');
}

function itemMarker(li: Element): string {
  const list = li.parentNode;
  if (!list || !isElement(list) || list.tagName !== 'ol') return '- ';
  const index = list.childNodes.filter((c) => isElement(c) && c.tagName === 'li').indexOf(li);
  return `${(Number(attr(list, 'start')) || 1) + index}. `;
}
