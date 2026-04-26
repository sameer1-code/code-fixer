import { parse as parseJavaScript } from '@babel/parser';
import * as csstree from 'css-tree';

const severityRank = {
  error: 0,
  warning: 1,
  info: 2,
};

const languageByExtension = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'javascript',
  tsx: 'javascript',
  html: 'html',
  htm: 'html',
  css: 'css',
  json: 'json',
};

export const languageOptions = [
  { id: 'auto', label: 'Auto detect', monaco: 'javascript' },
  { id: 'javascript', label: 'JavaScript / React', monaco: 'javascript' },
  { id: 'html', label: 'HTML', monaco: 'html' },
  { id: 'css', label: 'CSS', monaco: 'css' },
  { id: 'json', label: 'JSON', monaco: 'json' },
];

export function detectLanguage(code, fileName = '') {
  const extension = fileName.split('.').pop()?.toLowerCase();
  if (extension && languageByExtension[extension]) {
    return languageByExtension[extension];
  }

  const trimmed = code.trim();
  if (!trimmed) return 'javascript';
  if (/^[[{]/.test(trimmed) && /"[^"]+"\s*:/.test(trimmed)) return 'json';
  if (/<!doctype html|<html[\s>]|<body[\s>]|<section[\s>]|<div[\s>]/i.test(trimmed)) return 'html';
  if (/[.#][\w-]+\s*\{|@media\s|:\s*[^;{}]+;/.test(trimmed) && !/\bfunction\b|=>|import\s/.test(trimmed)) return 'css';
  return 'javascript';
}

export function analyzeCode({ code, language, fileName }) {
  const resolvedLanguage = language === 'auto' ? detectLanguage(code, fileName) : language;
  const diagnostics = [];

  if (!code.trim()) {
    return {
      language: resolvedLanguage,
      diagnostics: [
        createDiagnostic({
          severity: 'info',
          source: 'Code Doctor',
          rule: 'empty-file',
          title: 'No code to inspect',
          message: 'Paste code or open a sample to start static analysis.',
          line: 1,
          column: 1,
          explanation: 'The analyzer runs locally in the browser and needs source text before it can produce findings.',
          fixes: ['Paste JavaScript, React, HTML, CSS, or JSON into the editor.'],
        }),
      ],
    };
  }

  if (resolvedLanguage === 'javascript') diagnostics.push(...analyzeJavaScript(code));
  if (resolvedLanguage === 'html') diagnostics.push(...analyzeHtml(code));
  if (resolvedLanguage === 'css') diagnostics.push(...analyzeCss(code, fileName));
  if (resolvedLanguage === 'json') diagnostics.push(...analyzeJson(code));

  if (diagnostics.length === 0) {
    diagnostics.push(
      createDiagnostic({
        severity: 'info',
        source: 'Code Doctor',
        rule: 'clean-static-pass',
        title: 'No blocking issues found',
        message: 'Static checks did not find parser errors or enabled quality risks.',
        line: 1,
        column: 1,
        explanation: 'This phase checks syntax plus common browser-side quality and safety patterns. Runtime tests arrive in a later phase.',
        fixes: ['Run the code in its real app context to catch data, network, and integration errors.'],
      }),
    );
  }

  return {
    language: resolvedLanguage,
    diagnostics: diagnostics
      .map((diagnostic, index) => ({ ...diagnostic, id: `${diagnostic.rule}-${index}` }))
      .sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || a.line - b.line || a.column - b.column),
  };
}

function analyzeJavaScript(code) {
  const diagnostics = [];

  try {
    parseJavaScript(code, {
      sourceType: 'unambiguous',
      allowReturnOutsideFunction: true,
      errorRecovery: false,
      plugins: [
        'jsx',
        'typescript',
        'classProperties',
        'classPrivateProperties',
        'classPrivateMethods',
        'dynamicImport',
        'importMeta',
        'topLevelAwait',
      ],
    });
  } catch (error) {
    diagnostics.push(
      createDiagnostic({
        severity: 'error',
        source: 'Babel parser',
        rule: error.reasonCode || 'javascript-syntax',
        title: 'JavaScript syntax error',
        message: stripParserNoise(error.message),
        line: error.loc?.line ?? 1,
        column: (error.loc?.column ?? 0) + 1,
        explanation: 'The JavaScript parser could not build an abstract syntax tree, so bundlers and browsers will stop before running this file.',
        fixes: inferJavaScriptSyntaxFix(error.message),
      }),
    );
  }

  const lineChecks = [
    {
      rule: 'assignment-in-condition',
      pattern: /\b(if|while)\s*\([^)\n]*[^=!<>]=[^=>][^)\n]*\)/,
      severity: 'warning',
      title: 'Possible assignment inside condition',
      explanation: 'A single equals sign writes a value. Conditions usually need a comparison or a boolean expression.',
      fixes: ['Use === for comparison, or move the assignment before the condition if it is intentional.'],
    },
    {
      rule: 'loose-equality',
      pattern: /(^|[^=!])==([^=]|$)|!=([^=]|$)/,
      severity: 'warning',
      title: 'Loose equality can hide type bugs',
      explanation: 'Loose equality performs coercion before comparing values, which can make edge cases hard to debug.',
      fixes: ['Prefer === and !== unless you deliberately want JavaScript coercion.'],
    },
    {
      rule: 'loop-off-by-one',
      pattern: /for\s*\([^;]+;\s*[^;]+<=\s*[\w.]+\.length\s*;/,
      severity: 'warning',
      title: 'Possible off-by-one loop',
      explanation: 'Array indexes stop at length - 1. A <= length condition visits one extra undefined item.',
      fixes: ['Change <= array.length to < array.length for index-based loops.'],
    },
    {
      rule: 'react-state-mutation',
      pattern: /\b\w+\.(push|pop|shift|unshift|splice|sort|reverse)\s*\(/,
      severity: 'warning',
      title: 'Possible direct mutation',
      explanation: 'Mutating arrays or objects held in React state can prevent reliable re-renders and makes history hard to reason about.',
      fixes: ['Create a new array or object first, then pass the new reference to the setter.'],
    },
    {
      rule: 'missing-react-key',
      pattern: /\.map\s*\([^)]*=>\s*\(?\s*<\w+(?![^>]*\bkey=)/,
      severity: 'warning',
      title: 'Mapped JSX element may need a key',
      explanation: 'React uses key props to match list items between renders. Missing keys can cause stale DOM state.',
      fixes: ['Add a stable key prop from the item id or another persistent value. Avoid array index when order changes.'],
    },
    {
      rule: 'dynamic-code-execution',
      pattern: /\beval\s*\(|\bnew\s+Function\s*\(/,
      severity: 'error',
      title: 'Dynamic code execution detected',
      explanation: 'eval and new Function execute strings as code. This is a major injection risk when input can be influenced by users.',
      fixes: ['Replace dynamic execution with explicit parsing, a whitelist of commands, or a sandboxed backend runner.'],
    },
    {
      rule: 'raw-html-write',
      pattern: /document\.write\s*\(|\.innerHTML\s*=/,
      severity: 'warning',
      title: 'Raw HTML write detected',
      explanation: 'Writing raw HTML can create cross-site scripting vulnerabilities when the value is not trusted.',
      fixes: ['Use textContent for text, DOM APIs for elements, or sanitize trusted HTML before assigning it.'],
    },
    {
      rule: 'infinite-loop-risk',
      pattern: /while\s*\(\s*true\s*\)/,
      severity: 'warning',
      title: 'Infinite loop risk',
      explanation: 'An unconditional while loop needs a clear break path or it can freeze the browser tab.',
      fixes: ['Add a bounded condition, timeout guard, or explicit break when the task is complete.'],
    },
    {
      rule: 'debug-console',
      pattern: /\bconsole\.(log|debug|table)\s*\(/,
      severity: 'info',
      title: 'Debug console statement',
      explanation: 'Console calls are useful while debugging but often create noisy production logs.',
      fixes: ['Remove it, guard it behind a debug flag, or replace it with structured app logging.'],
    },
    {
      rule: 'todo-marker',
      pattern: /\b(TODO|FIXME)\b/i,
      severity: 'info',
      title: 'TODO marker found',
      explanation: 'TODO and FIXME comments are useful, but they should be tracked before release.',
      fixes: ['Convert the comment into an issue, test, or explicit follow-up task.'],
    },
  ];

  diagnostics.push(...scanLines(code, lineChecks, 'Static JS audit'));
  return diagnostics;
}

function analyzeHtml(code) {
  const diagnostics = [];
  const trimmed = code.trim();
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  const stack = [];
  const tagPattern = /<\/?([a-zA-Z][\w:-]*)([^>]*)>/g;
  const ids = new Map();
  let match;

  if (!/^<!doctype html>/i.test(trimmed)) {
    diagnostics.push(
      createDiagnostic({
        severity: 'warning',
        source: 'HTML audit',
        rule: 'missing-doctype',
        title: 'Missing HTML doctype',
        message: 'Add <!doctype html> at the top of the document.',
        line: 1,
        column: 1,
        explanation: 'The doctype keeps browsers in standards mode, which makes layout and CSS behavior more predictable.',
        fixes: ['Place <!doctype html> before the opening <html> tag.'],
      }),
    );
  }

  if (!/<meta\s+name=["']viewport["']/i.test(code)) {
    diagnostics.push(
      createDiagnostic({
        severity: 'warning',
        source: 'HTML audit',
        rule: 'missing-viewport',
        title: 'Missing responsive viewport',
        message: 'Mobile browsers may render this page as a wide desktop layout.',
        ...positionFromIndex(code, Math.max(code.search(/<head/i), 0)),
        explanation: 'A viewport meta tag is required for responsive layouts to scale correctly on phones.',
        fixes: ['Add <meta name="viewport" content="width=device-width, initial-scale=1.0"> inside <head>.'],
      }),
    );
  }

  while ((match = tagPattern.exec(code))) {
    const [raw, tagName, attributes] = match;
    const tag = tagName.toLowerCase();
    const position = positionFromIndex(code, match.index);

    const idMatch = attributes.match(/\sid=["']([^"']+)["']/i);
    if (idMatch) {
      const previous = ids.get(idMatch[1]);
      if (previous) {
        diagnostics.push(
          createDiagnostic({
            severity: 'warning',
            source: 'HTML audit',
            rule: 'duplicate-id',
            title: 'Duplicate id attribute',
            message: `The id "${idMatch[1]}" appears more than once.`,
            ...position,
            explanation: 'IDs must be unique in a document. Duplicate IDs break label targeting, anchors, and query selectors.',
            fixes: [`Rename this id or merge it with the earlier element at line ${previous.line}.`],
          }),
        );
      } else {
        ids.set(idMatch[1], position);
      }
    }

    if (/\son[a-z]+\s*=/i.test(attributes)) {
      diagnostics.push(
        createDiagnostic({
          severity: 'warning',
          source: 'HTML audit',
          rule: 'inline-event-handler',
          title: 'Inline event handler',
          message: 'Inline event handlers mix markup and behavior.',
          ...position,
          explanation: 'Inline handlers are harder to test and can make injection issues easier to introduce.',
          fixes: ['Move the handler into JavaScript with addEventListener or a framework event prop.'],
        }),
      );
    }

    if (raw.startsWith('</')) {
      const open = stack.pop();
      if (!open || open.tag !== tag) {
        diagnostics.push(
          createDiagnostic({
            severity: 'error',
            source: 'HTML parser',
            rule: 'mismatched-tag',
            title: 'Mismatched closing tag',
            message: `Found </${tag}> but expected ${open ? `</${open.tag}>` : 'an open element'}.`,
            ...position,
            explanation: 'Unbalanced HTML changes the document tree, which can make CSS and scripts target the wrong elements.',
            fixes: open ? [`Close <${open.tag}> before using </${tag}>, or change this closing tag.`] : ['Remove this closing tag or add its matching opening tag.'],
          }),
        );
      }
      continue;
    }

    if (!raw.endsWith('/>') && !voidTags.has(tag)) {
      stack.push({ tag, ...position });
    }
  }

  stack.reverse().forEach((open) => {
    diagnostics.push(
      createDiagnostic({
        severity: 'error',
        source: 'HTML parser',
        rule: 'unclosed-tag',
        title: 'Unclosed HTML tag',
        message: `<${open.tag}> is not closed.`,
        line: open.line,
        column: open.column,
        explanation: 'Every non-void HTML element needs a matching closing tag so the browser builds the intended tree.',
        fixes: [`Add </${open.tag}> in the correct place, or convert the element to a valid void element if appropriate.`],
      }),
    );
  });

  return diagnostics;
}

function analyzeCss(code, fileName) {
  const diagnostics = [];
  let ast = null;

  try {
    ast = csstree.parse(code, {
      filename: fileName || 'style.css',
      positions: true,
      parseValue: true,
      parseCustomProperty: false,
    });
  } catch (error) {
    diagnostics.push(
      createDiagnostic({
        severity: 'error',
        source: 'CSS parser',
        rule: 'css-syntax',
        title: 'CSS syntax error',
        message: error.message || 'CSS parser could not read this stylesheet.',
        line: error.line ?? error.loc?.line ?? 1,
        column: error.column ?? error.loc?.column ?? 1,
        explanation: 'The stylesheet cannot be parsed reliably until brackets, parentheses, and declaration syntax are valid.',
        fixes: ['Check for a missing semicolon, brace, parenthesis, or invalid declaration near this line.'],
      }),
    );
  }

  if (ast) {
    const ruleProperties = new Map();

    csstree.walk(ast, (node) => {
      if (node.type === 'Rule') {
        ruleProperties.clear();
      }

      if (node.type !== 'Declaration') return;
      const position = node.loc?.start ? { line: node.loc.start.line, column: node.loc.start.column } : positionFromIndex(code, 0);
      const property = node.property;

      if (ruleProperties.has(property)) {
        diagnostics.push(
          createDiagnostic({
            severity: 'info',
            source: 'CSS audit',
            rule: 'duplicate-property',
            title: 'Duplicate CSS property',
            message: `${property} is declared more than once in the same rule.`,
            ...position,
            explanation: 'Later duplicate declarations override earlier ones and can hide styling mistakes.',
            fixes: ['Keep only the intended declaration or split state-specific values into separate rules.'],
          }),
        );
      }
      ruleProperties.set(property, true);

      try {
        const match = csstree.lexer.matchProperty(property, node.value);
        if (!match.matched) {
          diagnostics.push(
            createDiagnostic({
              severity: 'warning',
              source: 'CSS lexer',
              rule: 'invalid-property-value',
              title: 'Invalid CSS property or value',
              message: `${property}: ${csstree.generate(node.value)} may not be valid.`,
              ...position,
              explanation: 'The CSS lexer could not match this declaration against known property grammar.',
              fixes: ['Check the property spelling and value type. Browser devtools will show whether it is ignored.'],
            }),
          );
        }
      } catch {
        diagnostics.push(
          createDiagnostic({
            severity: 'warning',
            source: 'CSS lexer',
            rule: 'unknown-property',
            title: 'Unknown CSS property',
            message: `${property} is not recognized by the local CSS grammar.`,
            ...position,
            explanation: 'Misspelled CSS properties are silently ignored by browsers.',
            fixes: ['Verify the spelling or replace it with a standard property.'],
          }),
        );
      }
    });
  }

  diagnostics.push(
    ...scanLines(
      code,
      [
        {
          rule: 'important-usage',
          pattern: /!important\b/,
          severity: 'warning',
          title: 'High-specificity override',
          explanation: '!important makes future changes harder because normal cascade rules can no longer override this declaration.',
          fixes: ['Prefer a clearer selector, component state class, or cascade layer before using !important.'],
        },
        {
          rule: 'large-fixed-width',
          pattern: /\bwidth\s*:\s*(1[2-9]\d{2}|[2-9]\d{3,})px\b/,
          severity: 'warning',
          title: 'Large fixed width',
          explanation: 'Large fixed widths often overflow on smaller screens.',
          fixes: ['Use max-width, minmax(), clamp(), percentages, or responsive grid tracks.'],
        },
        {
          rule: 'motion-without-guard',
          pattern: /\banimation\s*:/,
          severity: 'info',
          title: 'Animation should respect motion preferences',
          explanation: 'Motion-heavy interfaces should include a prefers-reduced-motion path for users who need less animation.',
          fixes: ['Add an @media (prefers-reduced-motion: reduce) rule to reduce or disable the animation.'],
        },
      ],
      'CSS audit',
    ),
  );

  return diagnostics;
}

function analyzeJson(code) {
  try {
    JSON.parse(code);
    return [];
  } catch (error) {
    const positionMatch = error.message.match(/position\s+(\d+)/i);
    const position = positionMatch ? positionFromIndex(code, Number(positionMatch[1])) : { line: 1, column: 1 };
    return [
      createDiagnostic({
        severity: 'error',
        source: 'JSON parser',
        rule: 'json-syntax',
        title: 'Invalid JSON',
        message: error.message,
        ...position,
        explanation: 'JSON is stricter than JavaScript objects. It does not allow trailing commas, comments, single quotes, or unquoted keys.',
        fixes: ['Remove trailing commas and comments, use double quotes, and make sure braces and brackets are balanced.'],
      }),
    ];
  }
}

function scanLines(code, checks, source) {
  const diagnostics = [];
  code.split(/\r?\n/).forEach((line, index) => {
    checks.forEach((check) => {
      const match = line.match(check.pattern);
      if (!match) return;
      diagnostics.push(
        createDiagnostic({
          severity: check.severity,
          source,
          rule: check.rule,
          title: check.title,
          message: check.message || line.trim(),
          line: index + 1,
          column: Math.max(1, (match.index ?? 0) + 1),
          explanation: check.explanation,
          fixes: check.fixes,
        }),
      );
    });
  });
  return diagnostics;
}

function createDiagnostic({ severity, source, rule, title, message, line, column, explanation, fixes }) {
  return {
    severity,
    source,
    rule,
    title,
    message,
    line: Math.max(1, line || 1),
    column: Math.max(1, column || 1),
    explanation,
    fixes: fixes?.length ? fixes : ['Inspect this location and adjust the source to match the intended behavior.'],
  };
}

function positionFromIndex(code, index) {
  const safeIndex = Math.max(0, Math.min(index, code.length));
  const before = code.slice(0, safeIndex);
  const lines = before.split(/\r?\n/);
  return {
    line: lines.length,
    column: lines.at(-1).length + 1,
  };
}

function stripParserNoise(message) {
  return message.replace(/\s*\(\d+:\d+\)\s*$/, '').trim();
}

function inferJavaScriptSyntaxFix(message) {
  const lower = message.toLowerCase();
  if (lower.includes('unterminated')) return ['Close the string, template literal, JSX tag, or comment that starts before this point.'];
  if (lower.includes('unexpected token')) return ['Check the token before this position. A comma, brace, parenthesis, or JSX closing tag is often missing.'];
  if (lower.includes('expected')) return ['Add the missing expected token, or remove the extra token immediately before this location.'];
  return ['Check nearby brackets, parentheses, JSX tags, commas, and import/export syntax.'];
}
