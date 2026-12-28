import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loadCatalog } from './components/componentSources.js';
import { ENV, type ConfigSource } from './config.js';
import { listTokenNames } from './tokens/tokens.js';
import { redactUrl } from './shared/fetchUrl.js';

/** The flags and variables that override the config file, for the prompt's header. */
function describeFlags(opts: ConfigSource): string {
  const o = opts.overrides ?? {};
  const flags = [
    o.tokensUrl !== undefined ? `${o.names?.tokensUrl ?? '--tokens-url'} ${redactUrl(o.tokensUrl)}` : null,
    o.library !== undefined ? `${o.names?.library ?? '--library'} ${o.library}` : null,
    o.guidanceUrl !== undefined ? `--guidance-url ${redactUrl(o.guidanceUrl)}` : null,
    o.guidancePageUrl !== undefined ? `${ENV.guidancePageUrl} ${redactUrl(o.guidancePageUrl)}` : null,
    o.docsUrl !== undefined ? `${ENV.docsUrl} ${redactUrl(o.docsUrl)}` : null,
  ].filter(Boolean);
  return flags.length ? ` (if present), with server settings ${flags.join(', ')}` : '';
}

/**
 * Text for the review_figma_frame prompt. Everything project-specific comes
 * from the project's own config at request time, so the same server works for
 * any company's design system.
 */
export async function reviewFigmaFramePrompt(
  figmaUrl: string,
  opts: ConfigSource,
  context?: string,
): Promise<string> {
  let intents: string;
  let tokens: string;
  let guidance: string;
  try {
    const { config, entries } = await loadCatalog(opts);
    guidance =
      opts.overrides?.guidanceUrl !== undefined
        ? `a shared catalog at ${redactUrl(opts.overrides.guidanceUrl)}`
        : opts.overrides?.guidancePageUrl !== undefined
        ? `one page, ${redactUrl(opts.overrides.guidancePageUrl)} (ask it a question with query)`
        : opts.overrides?.docsUrl !== undefined
        ? `the documentation site at ${redactUrl(opts.overrides.docsUrl)} (ask it a question with query)`
        : config.guidance?.length
          ? [...new Set(config.guidance.map((g) => `${g.component} (${g.platform})`))].join(', ')
          : '(none configured)';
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
    guidance = problem;
  }
  const supplied = context?.trim()
    ? `\nContext supplied with this request (code, notes or facts about the layout):\n${context.trim()}\n`
    : '';

  return `Review this Figma frame against the project's design system and propose how to implement it:
${figmaUrl}

Project: ${opts.projectRoot}
Design system config: ${opts.configPath}${describeFlags(opts)}
Mapped component intents (look up with resolve_component): ${intents}
Design tokens (look up with get_design_token): ${tokens}
Design guidance pages (read with get_design_guidance): ${guidance}
${supplied}
Work through these steps in order.

1. Read the frame
- Read the frame with the connected Figma MCP tools, following any setup that server asks for (sessions, skills) before its read tools.
- Record exact values: text exactly as written (case and spacing included), fills as hex, font family/size/weight, padding, radius, size.
- If no Figma tools are connected or the frame can't be read, say what is missing and don't guess the design. If code was supplied with this request, continue with that code alone and say the frame was not read; otherwise stop.

2. Identify components, then intents
- When the supplied code names a component (for example the tag of a JSX element), look that component up by its name. Pass the code's import and, when known, its file path: the import decides which library is reviewed, even if the project prefers another. Don't swap in an intent for it, and don't ask which library it is.
- Assign a design intent separately, and only when the frame or the context supplied with this request supports it. A mapping tells you which component implements an intent; finding that component in the code doesn't prove the reverse, because the same component can serve several intents.
- When the frame and context don't show which intent an element serves (for example how important it is relative to other actions), record its intent as undetermined and name the fact that would decide it.
- For an element seen only in the frame, with no code, choose from the mapped intents above where the frame supports one.
- If an element fits none of the mapped intents, keep it in the list as a missing mapping. Don't invent an intent name and treat it as mapped.

3. Check mappings and tokens with the design-system tools
- Call resolve_component with the name of each component the code names, and with each intent you assigned in step 2. Use the component, import and installed version it returns. For a component the code names, pass import and file here and to get_component_props.
- If a result has status choose-library, ask the developer its one question and wait before choosing. If a package is reported as not installed, name it; don't review another library in its place.
- If a result has status local-component, report the project component's own props separately from those of the library components under it.
- Call get_design_token for each token that corresponds to a value you read (color, spacing, radius, typography).
- Call get_design_guidance for each component that has a configured page, on the platform the frame or code targets, to learn how the design system says it should be used.
- Call get_component_props for the props you would set or that the code already sets. A prop it marks unverified is not known to be invalid: confirm it with the project's type checker before calling it unsupported.
- When a tool returns an error, report it as found. Don't substitute a guess.

4. Keep three kinds of evidence apart
- Design guidance: what the configured guidance says. Quote it briefly and cite its section and source URL.
- Component API: what the installed component accepts. Cite the declaration file and installed version from get_component_props, or the type checker's error. Whether a prop value is accepted doesn't depend on layout, so state it without conditions.
- Inference: what you conclude from the supplied frame, code or context. Say what you saw that leads to it.
- Don't let one stand in for another: a value the API accepts can still go against the guidance, and guidance doesn't make a value compile.
- Some recommendations depend on facts the frame, code and context don't show: for example the other actions on the screen, which action matters most, or the platform. For those, name the missing fact and make the recommendation conditional ("if this is the only primary action, use X; if another action is primary, use Y"). Give a single recommendation only when the supplied material states the fact.

5. Show a short proposal
- A table: element | Figma value | component (package@version) | intent | token → value | match?
  - component: the component found in step 3, by the name the code uses where it names one.
  - intent: a mapped intent only where the frame or context supports it; otherwise "undetermined" and the missing fact. An undetermined intent doesn't block API findings.
  - match?: state component API findings definitely wherever the declarations or the type checker settle them (for example a prop value the component doesn't accept), even when the intent is undetermined. Keep design judgments that depend on the intent conditional.
- Missing mappings: elements with no mapped intent, and Figma values with no token.
- Design differences: every place the frame and the project disagree (text, color, size, spacing, radius). For text on a fill, give the contrast ratio of both and whether it meets WCAG AA.
- Findings by source: for each issue, the guidance, the component API and your inference, kept separate as in step 4.
- Open decisions: for each missing mapping, difference or missing fact, the options and your recommendation (conditional where step 4 says so). These are the developer's decisions to make, so state them as questions; don't resolve them silently.
- The files and edits you would make, briefly.

6. Wait for approval
- Stop after the proposal. Make no edits until the developer approves.
- Apply only what they approve. If their answer changes the plan, follow their version.

7. After approval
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
        "Read a Figma frame (and any code supplied), check it against the project's guidance, component API and tokens, " +
          'keeping those apart, and propose changes. ' +
        'Waits for approval before editing, then builds and runs accessibility checks.',
      argsSchema: {
        figma_url: z.string().min(1).describe('Link to the Figma frame, including its node-id'),
        context: z
          .string()
          .optional()
          .describe(
            'Optional: code to review alongside the frame, or facts about the layout it sits in ' +
              '(for example which action is the primary one)',
          ),
      },
    },
    async ({ figma_url, context }) => ({
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: await reviewFigmaFramePrompt(figma_url.trim(), opts, context) },
        },
      ],
    }),
  );
}
