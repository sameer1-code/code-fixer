import { createServer } from 'node:http';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { analyzeCode, detectLanguage } from '../src/diagnostics.js';

const PORT = Number(process.env.CODE_DOCTOR_PORT || 8787);
const MAX_BODY_BYTES = 9 * 1024 * 1024;
const MAX_FILE_BYTES = 450 * 1024;
const MAX_FILES = 180;
const ANALYZABLE_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.html',
  '.htm',
  '.css',
  '.json',
]);
const IGNORED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  '.git',
  '.next',
  'coverage',
  '.turbo',
  '.cache',
]);

const eslint = new ESLint({
  overrideConfigFile: true,
  fix: false,
  overrideConfig: [
    {
      files: ['**/*.{js,jsx,mjs,cjs}'],
      languageOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        parserOptions: {
          ecmaFeatures: {
            jsx: true,
          },
        },
        globals: {
          console: 'readonly',
          document: 'readonly',
          window: 'readonly',
          navigator: 'readonly',
          React: 'readonly',
          setTimeout: 'readonly',
          clearTimeout: 'readonly',
        },
      },
      rules: {
        'constructor-super': 'error',
        'for-direction': 'error',
        'getter-return': 'error',
        'no-async-promise-executor': 'error',
        'no-class-assign': 'error',
        'no-cond-assign': ['error', 'always'],
        'no-const-assign': 'error',
        'no-dupe-args': 'error',
        'no-dupe-class-members': 'error',
        'no-dupe-else-if': 'error',
        'no-dupe-keys': 'error',
        'no-duplicate-case': 'error',
        'no-eval': 'error',
        'no-implied-eval': 'error',
        'no-import-assign': 'error',
        'no-loss-of-precision': 'error',
        'no-new-native-nonconstructor': 'error',
        'no-obj-calls': 'error',
        'no-promise-executor-return': 'warning',
        'no-self-assign': 'error',
        'no-setter-return': 'error',
        'no-sparse-arrays': 'error',
        'no-this-before-super': 'error',
        'no-unreachable': 'error',
        'no-unsafe-finally': 'error',
        'no-unsafe-negation': 'error',
        'no-unused-vars': ['warning', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
        'no-use-before-define': ['warning', { functions: false }],
        eqeqeq: ['warning', 'always'],
        curly: ['warning', 'multi-line'],
      },
    },
  ],
});

const server = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Headers', 'content-type');
  response.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');

  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return;
  }

  try {
    if (request.method === 'GET' && request.url === '/api/health') {
      sendJson(response, 200, {
        ok: true,
        service: 'code-doctor-api',
        phase: 6,
        tools: ['Code Doctor static rules', 'ESLint', 'TypeScript compiler', 'safe patch application', 'browser worker runtime sandbox', 'local repair planning', 'local session persistence'],
      });
      return;
    }

    if (request.method === 'POST' && request.url === '/api/analyze-project') {
      const body = await readJsonBody(request);
      const result = await analyzeProject(body);
      sendJson(response, 200, result);
      return;
    }

    if (request.method === 'POST' && request.url === '/api/apply-patches') {
      const body = await readJsonBody(request);
      const result = await applySelectedPatches(body);
      sendJson(response, 200, result);
      return;
    }

    sendJson(response, 404, { ok: false, error: 'Route not found' });
  } catch (error) {
    const status = error.statusCode || 500;
    sendJson(response, status, {
      ok: false,
      error: error.message || 'Unexpected analyzer failure',
    });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Code Doctor API listening on http://127.0.0.1:${PORT}`);
});

async function analyzeProject(payload) {
  const startedAt = performance.now();
  const files = sanitizeFiles(payload?.files);
  const analyzedFiles = [];
  const skippedFiles = [];
  const patches = [];

  for (const file of files) {
    if (!shouldAnalyzePath(file.path)) {
      skippedFiles.push({ path: file.path, reason: 'ignored or unsupported extension' });
      continue;
    }
    if (byteLength(file.content) > MAX_FILE_BYTES) {
      skippedFiles.push({ path: file.path, reason: 'file exceeds analyzer size limit' });
      continue;
    }

    const language = detectLanguage(file.content, file.path);
    const local = analyzeCode({ code: file.content, language, fileName: file.path });
    const backendDiagnostics = [
      ...local.diagnostics.map((diagnostic) => normalizeDiagnostic(diagnostic, file.path, 'static')),
      ...(await runEslint(file, language)),
      ...runTypeScriptDiagnostics(file),
    ];

    const meaningfulDiagnostics = collapseCleanPass(backendDiagnostics);
    const filePatches = makePatchSuggestions(file, meaningfulDiagnostics);
    patches.push(...filePatches);

    analyzedFiles.push({
      path: file.path,
      language,
      size: byteLength(file.content),
      diagnostics: meaningfulDiagnostics,
    });
  }

  const diagnostics = analyzedFiles.flatMap((file) =>
    file.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      filePath: file.path,
    })),
  );
  const counts = countBySeverity(diagnostics);
  const score = Math.max(0, 100 - counts.error * 24 - counts.warning * 7 - counts.info * 2);

  return {
    ok: true,
    summary: {
      filesReceived: payload?.files?.length ?? 0,
      filesAnalyzed: analyzedFiles.length,
      filesSkipped: skippedFiles.length,
      diagnostics: diagnostics.length,
      counts,
      score,
      elapsedMs: Math.round(performance.now() - startedAt),
      tools: ['Code Doctor static rules', 'ESLint core rules', 'TypeScript compiler diagnostics'],
      limits: {
        maxFiles: MAX_FILES,
        maxBodyBytes: MAX_BODY_BYTES,
        maxFileBytes: MAX_FILE_BYTES,
      },
    },
    files: analyzedFiles,
    diagnostics,
    patches,
    skippedFiles,
  };
}

async function applySelectedPatches(payload) {
  const startedAt = performance.now();
  const files = sanitizeFiles(payload?.files);
  const selectedPatchIds = new Set(Array.isArray(payload?.patchIds) ? payload.patchIds.map(String) : []);

  if (selectedPatchIds.size === 0) {
    throw httpError(400, 'Select at least one patch to apply.');
  }

  const analysis = await analyzeProject({ files });
  const safePatches = analysis.patches.filter((patch) => selectedPatchIds.has(patch.id));
  const rejectedPatches = [...selectedPatchIds]
    .filter((id) => !safePatches.some((patch) => patch.id === id))
    .map((id) => ({ id, reason: 'patch was not regenerated by the analyzer' }));
  const contentByPath = new Map(files.map((file) => [file.path, file.content]));
  const patchesByFile = groupPatchesByFile(safePatches);
  const appliedPatches = [];

  for (const [filePath, patches] of patchesByFile) {
    const originalContent = contentByPath.get(filePath);
    if (typeof originalContent !== 'string') {
      patches.forEach((patch) => {
        rejectedPatches.push({ id: patch.id, reason: 'source file is missing from request' });
      });
      continue;
    }

    const result = applyPatchesToContent(originalContent, patches);
    contentByPath.set(filePath, result.content);
    appliedPatches.push(...result.applied);
    rejectedPatches.push(...result.rejected);
  }

  const fixedFiles = files.map((file) => ({
    path: file.path,
    content: contentByPath.get(file.path) ?? file.content,
    changed: (contentByPath.get(file.path) ?? file.content) !== file.content,
  }));
  const changedFiles = fixedFiles.filter((file) => file.changed);
  const verification = await analyzeProject({ files: fixedFiles });

  return {
    ok: true,
    summary: {
      requestedPatches: selectedPatchIds.size,
      appliedPatches: appliedPatches.length,
      rejectedPatches: rejectedPatches.length,
      filesReturned: fixedFiles.length,
      changedFiles: changedFiles.length,
      elapsedMs: Math.round(performance.now() - startedAt),
    },
    appliedPatches,
    rejectedPatches,
    fixedFiles,
    changedFiles,
    verification: {
      counts: verification.summary.counts,
      diagnostics: verification.summary.diagnostics,
      score: verification.summary.score,
    },
  };
}

function sanitizeFiles(files) {
  if (!Array.isArray(files)) {
    throw httpError(400, 'Request body must include a files array.');
  }

  return files.slice(0, MAX_FILES).map((file, index) => {
    const rawPath = String(file?.path || file?.name || `file-${index}.txt`);
    return {
      path: normalizePath(rawPath),
      content: typeof file?.content === 'string' ? file.content : '',
    };
  });
}

function normalizePath(filePath) {
  return filePath
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .join('/');
}

function shouldAnalyzePath(filePath) {
  const parts = filePath.split('/');
  if (parts.some((part) => IGNORED_SEGMENTS.has(part))) return false;
  return ANALYZABLE_EXTENSIONS.has(extensionOf(filePath));
}

async function runEslint(file, language) {
  if (language !== 'javascript' || !/\.(js|jsx|mjs|cjs)$/i.test(file.path)) return [];

  try {
    const results = await eslint.lintText(file.content, { filePath: file.path });
    return results.flatMap((result) =>
      result.messages.map((message) => ({
        id: `eslint-${message.ruleId || 'parser'}-${message.line}-${message.column}`,
        severity: message.severity === 2 ? 'error' : 'warning',
        source: 'ESLint',
        channel: 'lint',
        rule: message.ruleId || 'eslint-parser',
        title: message.ruleId ? `ESLint: ${message.ruleId}` : 'ESLint parser error',
        message: message.message,
        line: message.line || 1,
        column: message.column || 1,
        explanation: explainEslintRule(message.ruleId),
        fixes: suggestEslintFix(message.ruleId),
      })),
    );
  } catch (error) {
    return [
      {
        id: 'eslint-failure-1-1',
        severity: 'warning',
        source: 'ESLint',
        channel: 'lint',
        rule: 'eslint-failure',
        title: 'ESLint could not analyze this file',
        message: error.message,
        line: 1,
        column: 1,
        explanation: 'ESLint failed before producing rule diagnostics. This is usually caused by syntax or configuration it cannot parse.',
        fixes: ['Fix syntax errors first, then run project analysis again.'],
      },
    ];
  }
}

function runTypeScriptDiagnostics(file) {
  if (!/\.(ts|tsx)$/i.test(file.path)) return [];

  const compilerOptions = {
    allowJs: false,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.ReactJSX,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(compilerOptions);
  const normalizedPath = file.path;
  const baseGetSourceFile = host.getSourceFile.bind(host);
  const baseReadFile = host.readFile.bind(host);
  const baseFileExists = host.fileExists.bind(host);

  host.getSourceFile = (fileName, languageVersion) => {
    if (normalizePath(fileName) === normalizedPath || fileName === normalizedPath) {
      return ts.createSourceFile(normalizedPath, file.content, languageVersion, true);
    }
    return baseGetSourceFile(fileName, languageVersion);
  };
  host.readFile = (fileName) => (normalizePath(fileName) === normalizedPath ? file.content : baseReadFile(fileName));
  host.fileExists = (fileName) => normalizePath(fileName) === normalizedPath || baseFileExists(fileName);
  host.writeFile = () => {};

  const program = ts.createProgram([normalizedPath], compilerOptions, host);
  const diagnostics = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...program.getOptionsDiagnostics(),
  ];

  return diagnostics.slice(0, 30).map((diagnostic) => {
    const position =
      diagnostic.file && typeof diagnostic.start === 'number'
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
        : { line: 0, character: 0 };

    return {
      id: `typescript-${diagnostic.code}-${position.line + 1}-${position.character + 1}`,
      severity: diagnostic.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
      source: 'TypeScript',
      channel: 'typecheck',
      rule: `TS${diagnostic.code}`,
      title: `TypeScript TS${diagnostic.code}`,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
      line: position.line + 1,
      column: position.character + 1,
      explanation: 'The TypeScript compiler found a syntax, type, or configuration problem in this file.',
      fixes: ['Follow the TS error message, then rerun project analysis to confirm the typecheck path is clean.'],
    };
  });
}

function normalizeDiagnostic(diagnostic, filePath, channel) {
  return {
    id: `${channel}-${diagnostic.id || diagnostic.rule}-${diagnostic.line}-${diagnostic.column}`,
    severity: diagnostic.severity,
    source: diagnostic.source,
    channel,
    rule: diagnostic.rule,
    title: diagnostic.title,
    message: diagnostic.message,
    line: diagnostic.line,
    column: diagnostic.column,
    explanation: diagnostic.explanation,
    fixes: diagnostic.fixes,
    filePath,
  };
}

function collapseCleanPass(diagnostics) {
  const actionable = diagnostics.filter((diagnostic) => diagnostic.rule !== 'clean-static-pass');
  return actionable.length > 0 ? actionable : diagnostics;
}

function makePatchSuggestions(file, diagnostics) {
  const lines = file.content.split(/\r?\n/);
  const suggestions = [];

  diagnostics.forEach((diagnostic) => {
    const lineIndex = diagnostic.line - 1;
    const original = lines[lineIndex] ?? '';
    let replacement = null;
    let confidence = 'medium';

    if (diagnostic.rule === 'loop-off-by-one') {
      replacement = original.replace(/<=\s*([\w.]+\.length)/, '< $1');
      confidence = 'high';
    }

    if (diagnostic.rule === 'debug-console') {
      replacement = '';
      confidence = 'medium';
    }

    if (diagnostic.rule === 'loose-equality' || diagnostic.rule === 'eqeqeq') {
      replacement = original.replace(/([^=!])==([^=])/g, '$1===$2').replace(/!=([^=])/g, '!==$1');
      confidence = 'medium';
    }

    if (diagnostic.rule === 'missing-viewport') {
      const headLine = lines.findIndex((line) => /<head[\s>]/i.test(line));
      if (headLine >= 0) {
        suggestions.push({
          id: `patch-${file.path}-viewport`,
          operation: 'insertLine',
          filePath: file.path,
          rule: diagnostic.rule,
          title: 'Insert responsive viewport meta tag',
          confidence: 'high',
          line: headLine + 2,
          before: '',
          after: '    <meta name="viewport" content="width=device-width, initial-scale=1.0">',
          description: 'Adds the standard viewport tag inside the document head.',
        });
      }
      return;
    }

    if (diagnostic.rule === 'json-syntax') {
      const cleaned = file.content.replace(/,\s*([}\]])/g, '$1');
      if (cleaned !== file.content) {
        suggestions.push({
          id: `patch-${file.path}-json-trailing-commas`,
          operation: 'transformJsonTrailingCommas',
          filePath: file.path,
          rule: diagnostic.rule,
          title: 'Remove JSON trailing commas',
          confidence: 'medium',
          line: diagnostic.line,
          before: 'Trailing comma before ] or }',
          after: 'Comma removed',
          description: 'JSON does not allow trailing commas. This preview removes simple trailing comma cases.',
        });
      }
      return;
    }

    if (!replacement || replacement === original) return;
    suggestions.push({
      id: `patch-${file.path}-${diagnostic.rule}-${diagnostic.line}`,
      operation: 'replaceLine',
      filePath: file.path,
      rule: diagnostic.rule,
      title: `Suggested fix for ${diagnostic.title}`,
      confidence,
      line: diagnostic.line,
      before: original,
      after: replacement,
      description: diagnostic.fixes?.[0] || 'Safe mechanical edit preview.',
    });
  });

  return suggestions.slice(0, 40);
}

function applyPatchesToContent(content, patches) {
  let nextContent = content;
  const applied = [];
  const rejected = [];

  const transforms = patches.filter((patch) => patch.operation === 'transformJsonTrailingCommas');
  transforms.forEach((patch) => {
    const transformed = nextContent.replace(/,\s*([}\]])/g, '$1');
    if (transformed === nextContent) {
      rejected.push({ id: patch.id, reason: 'JSON trailing comma transform made no change' });
      return;
    }
    nextContent = transformed;
    applied.push(patch);
  });

  const linePatches = patches
    .filter((patch) => patch.operation === 'replaceLine' || patch.operation === 'insertLine')
    .toSorted((a, b) => b.line - a.line || a.id.localeCompare(b.id));

  linePatches.forEach((patch) => {
    const lineEnding = nextContent.includes('\r\n') ? '\r\n' : '\n';
    const lines = nextContent.split(/\r?\n/);
    const lineIndex = Math.max(0, patch.line - 1);

    if (patch.operation === 'insertLine') {
      const insertIndex = Math.min(lines.length, lineIndex);
      lines.splice(insertIndex, 0, patch.after);
      nextContent = lines.join(lineEnding);
      applied.push(patch);
      return;
    }

    const currentLine = lines[lineIndex] ?? '';
    if (currentLine !== patch.before) {
      rejected.push({ id: patch.id, reason: 'source line changed after analysis' });
      return;
    }

    if (patch.after === '') {
      lines.splice(lineIndex, 1);
    } else {
      lines[lineIndex] = patch.after;
    }
    nextContent = lines.join(lineEnding);
    applied.push(patch);
  });

  return { content: nextContent, applied, rejected };
}

function groupPatchesByFile(patches) {
  const grouped = new Map();
  patches.forEach((patch) => {
    if (!grouped.has(patch.filePath)) grouped.set(patch.filePath, []);
    grouped.get(patch.filePath).push(patch);
  });
  return grouped;
}

function countBySeverity(diagnostics) {
  return diagnostics.reduce(
    (counts, diagnostic) => {
      counts[diagnostic.severity] += 1;
      return counts;
    },
    { error: 0, warning: 0, info: 0 },
  );
}

function extensionOf(filePath) {
  const match = filePath.toLowerCase().match(/\.[^.]+$/);
  return match ? match[0] : '';
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8');
}

function explainEslintRule(ruleId) {
  const explanations = {
    'no-cond-assign': 'Assignments inside conditions are often mistakes because they change state while deciding control flow.',
    'no-unused-vars': 'Unused variables increase noise and often mean a refactor left dead code behind.',
    'no-use-before-define': 'Using a value before it is defined can create temporal dead zone errors or confusing control flow.',
    'no-eval': 'eval executes strings as code and can turn user-controlled text into a code injection vulnerability.',
    'no-implied-eval': 'String-based timers and dynamic functions behave like eval and carry similar injection risk.',
    eqeqeq: 'Strict equality avoids JavaScript type coercion surprises.',
    curly: 'Braces make branching behavior explicit and reduce future editing mistakes.',
  };
  return explanations[ruleId] || 'ESLint identified a JavaScript quality, correctness, or safety rule violation.';
}

function suggestEslintFix(ruleId) {
  const suggestions = {
    'no-cond-assign': ['Use === for comparison, or move the assignment before the condition if it is intentional.'],
    'no-unused-vars': ['Remove the unused binding, use it, or prefix intentional unused parameters with _.'],
    'no-use-before-define': ['Move the declaration above the first use, or convert control flow so the value is initialized first.'],
    'no-eval': ['Replace eval with explicit parsing, a whitelist, or a sandboxed backend runner.'],
    'no-implied-eval': ['Pass a function reference instead of a string to timers or callbacks.'],
    eqeqeq: ['Use === or !== to avoid implicit type conversion.'],
    curly: ['Add braces around the branch body.'],
  };
  return suggestions[ruleId] || ['Open the ESLint rule details and apply the recommended source change.'];
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.destroy();
        reject(httpError(413, 'Project payload is too large for this phase.'));
        return;
      }
      chunks.push(chunk);
    });

    request.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(httpError(400, 'Request body must be valid JSON.'));
      }
    });

    request.on('error', reject);
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
