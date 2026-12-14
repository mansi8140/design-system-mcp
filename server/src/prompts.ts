import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loadCatalog } from './components/componentSources.js';
import type { ConfigSource } from './config.js';
import { listTokenNames } from './tokens/tokens.js';

/** The flags that override the config file, for the prompt's header. */
function describeFlags(opts: ConfigSource): string {
  const o = opts.overrides ?? {};
  const flags = [
    o.tokensUrl !== undefined ? `--tokens-url ${o.tokensUrl}` : null,
    o.library !== undefined ? `--library ${o.library}` : null,
    o.guidanceUrl !== undefined ? `--guidance-url ${o.guidanceUrl}` : null,
  ].filter(Boolean);
  return flags.length ? ` (if present), with server flags ${flags.join(', ')}` : '';
}

/**
 * Text for the review_figma_frame prompt. Everything project-specific comes
 * from the project's own config at request time, so the same server works for
 * any company's design system.
 */
export async function reviewFigmaFramePrompt(
  figmaUrl: string,
  opts: ConfigSource,
): Promise<string> {
  let intents: string;
  let tokens: string;
  try {
    const { entries } = await loadCatalog(opts);
    const named = [...entries].filter(([, e]) => e.origin !== 'library').map(([i]) => i).sort();
    const libraries = new Map<string, number>();
    for (const e of entries.values()) {
      if (e.origin === 'library') libraries.set(e.mapping.package, (libraries.get(e.mapping.package) ?? 0) + 1);
    }
    const discovered = [...libraries].map(([pkg, n]) => `${n} components discovered from ${pkg} (find them with list_components)`);
    intents = [...(named.length ? [named.join(', ')] : []), ...discovered].join('; ') || '(none mapped yet)';
    const tokenNames = await listTokenNames(opts);
    tokens = tokenNames.length ? tokenNames.join(', ') : '(none configured)';
  } catch (err) {
    // Still give a usable prompt; the tools will report the same problem.
    const problem = `unavailable: ${(err as Error).message}`;
    intents = problem;
    tokens = problem;
  }

  return `Review this Figma frame against the project's design system and propose how to implement it:
${figmaUrl}

Project: ${opts.projectRoot}
Design system config: ${opts.configPath}${describeFlags(opts)}
Mapped component intents (look up with resolve_component): ${intents}
Design tokens (look up with get_design_token): ${tokens}

Work through these steps in order.

1. Read the frame
- Read the frame with the connected Figma MCP tools, following any setup that server asks for (sessions, skills) before its read tools.
- Record exact values: text exactly as written (case and spacing included), fills as hex, font family/size/weight, padding, radius, size.
- If no Figma tools are connected or the frame can't be read, stop and say what is missing. Don't guess the design.

2. Identify candidate components
- For each UI element in the frame, name the design intent it serves, choosing from the mapped intents above where one fits (for example, the intent whose component is the main call to action).
- If an element fits none of them, keep it in the list as a missing mapping. Don't invent an intent name and treat it as mapped.

3. Check mappings and tokens with the design-system tools
- Call resolve_component for each candidate intent. Use the component, import and installed version it returns.
- Call get_design_token for each token that corresponds to a value you read (color, spacing, radius, typography).
- When a tool returns an error, report it as found. Don't substitute a guess.

4. Show a short proposal
- A table: element | Figma value | intent → component (package@version) | token → value | match?
- Missing mappings: elements with no mapped intent, and Figma values with no token.
- Design differences: every place the frame and the project disagree (text, color, size, spacing, radius). For text on a fill, give the contrast ratio of both and whether it meets WCAG AA.
- Open decisions: for each missing mapping or difference, the options and your recommendation. These are the developer's decisions to make, so state them as questions; don't resolve them silently.
- The files and edits you would make, briefly.

5. Wait for approval
- Stop after the proposal. Make no edits until the developer approves.
- Apply only what they approve. If their answer changes the plan, follow their version.

6. After approval
- Make the agreed edits with the components and imports resolve_component returned, and use the project's tokens instead of hard-coded values where a token exists.
- Run the project's build (see its package.json scripts) and report the result.
- Run accessibility checks on the changed screen. Use the project's own accessibility tests if it has them. Otherwise run Playwright with axe-core against a local preview of the build, with the tooling installed outside the project so its dependencies don't change.
- For each changed interactive element verify: its role, that its accessible name matches the agreed label, that it can be reached with Tab, that it shows a visible focus indicator, and that its text contrast meets WCAG AA.
- Report what passed, what failed with suggested fixes, and the files changed. Don't commit unless asked.`;
}

/** Registers the review_figma_frame prompt, which returns reviewFigmaFramePrompt's text as one user message. */
export function registerPrompts(server: McpServer, opts: ConfigSource): void {
  server.registerPrompt(
    'review_figma_frame',
    {
      title: 'Review Figma frame',
      description:
        "Read a Figma frame, match it to the project's mapped components and tokens, and propose changes. " +
        'Waits for approval before editing, then builds and runs accessibility checks.',
      argsSchema: {
        figma_url: z.string().min(1).describe('Link to the Figma frame, including its node-id'),
      },
    },
    async ({ figma_url }) => ({
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: await reviewFigmaFramePrompt(figma_url.trim(), opts) },
        },
      ],
    }),
  );
}
