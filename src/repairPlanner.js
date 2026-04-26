const severityWeight = {
  error: 6,
  warning: 3,
  info: 1,
};

const categoryMeta = {
  syntax: {
    label: 'Parser and Syntax Blockers',
    summary: 'The code cannot be read reliably until these syntax or structural problems are fixed.',
    priority: 100,
    steps: [
      'Fix syntax and parser errors before chasing warnings.',
      'Re-run analysis after each parser fix because one syntax issue can hide several downstream findings.',
      'Use the editor marker location first, then check the line immediately before it.',
    ],
  },
  runtime: {
    label: 'Runtime Failure Path',
    summary: 'The code starts but fails during execution, times out, or reaches unsafe runtime behavior.',
    priority: 95,
    steps: [
      'Start from the first runtime stack frame inside user code.',
      'Inspect the values used on that line and add guards or defaults.',
      'If the sandbox timed out, reduce loops or add a clear stopping condition.',
    ],
  },
  security: {
    label: 'Security and Injection Risk',
    summary: 'The code uses patterns that can execute untrusted input or write unsafe markup.',
    priority: 90,
    steps: [
      'Remove dynamic code execution and raw HTML writes before release.',
      'Replace string execution with explicit parsing or a whitelist.',
      'Keep unsafe APIs out of user-controlled paths.',
    ],
  },
  types: {
    label: 'Type Contract Mismatch',
    summary: 'The TypeScript checker found values that do not match declared contracts.',
    priority: 84,
    steps: [
      'Fix the first type error in each file, then re-run the checker.',
      'Confirm whether the type or the assigned value is the source of truth.',
      'Add narrow guards around unknown input before assigning it to strict types.',
    ],
  },
  correctness: {
    label: 'Logic and Data Flow Risk',
    summary: 'The code has patterns that commonly produce stale UI, off-by-one bugs, or accidental assignment.',
    priority: 74,
    steps: [
      'Fix assignments inside conditions and suspicious loop bounds.',
      'Avoid mutating React state directly; create new references instead.',
      'Prefer strict equality to avoid coercion surprises.',
    ],
  },
  structure: {
    label: 'Markup, Style, and Accessibility Structure',
    summary: 'HTML/CSS structure can break layout, selectors, responsive behavior, or browser parsing.',
    priority: 62,
    steps: [
      'Repair invalid tags and duplicated IDs first.',
      'Add responsive metadata and remove large fixed widths.',
      'Use browser devtools after static fixes to confirm layout behavior.',
    ],
  },
  maintenance: {
    label: 'Maintenance and Cleanup',
    summary: 'The code is runnable, but cleanup will make future debugging easier.',
    priority: 40,
    steps: [
      'Remove dead variables and debug console output.',
      'Turn TODO comments into tracked work.',
      'Keep noisy warnings out of the production path.',
    ],
  },
};

export function buildRepairPlan({
  activeFile,
  diagnostics,
  projectResult,
  runtimeResult,
  applyResult,
}) {
  const sourceDiagnostics = projectResult?.diagnostics?.length
    ? projectResult.diagnostics
    : diagnostics.map((diagnostic) => ({
        ...diagnostic,
        filePath: activeFile?.fileName || activeFile?.name || 'current-file',
      }));

  const normalized = sourceDiagnostics.map((diagnostic, index) => {
    const category = categorizeDiagnostic(diagnostic);
    return {
      id: diagnostic.id || `${diagnostic.filePath}-${diagnostic.rule}-${diagnostic.line}-${index}`,
      filePath: diagnostic.filePath || activeFile?.fileName || 'current-file',
      severity: diagnostic.severity || 'info',
      title: diagnostic.title || diagnostic.rule || 'Finding',
      message: diagnostic.message || '',
      rule: diagnostic.rule || 'unknown',
      source: diagnostic.source || 'Code Doctor',
      line: diagnostic.line || 1,
      column: diagnostic.column || 1,
      category,
      score: severityWeight[diagnostic.severity] ?? 1,
    };
  });

  const runtimeIssue = makeRuntimeIssue(runtimeResult, activeFile);
  if (runtimeIssue) normalized.unshift(runtimeIssue);

  const rootCauses = Object.entries(groupBy(normalized, (item) => item.category))
    .map(([category, items]) => {
      const meta = categoryMeta[category] || categoryMeta.maintenance;
      const files = unique(items.map((item) => item.filePath));
      const score = meta.priority + items.reduce((sum, item) => sum + item.score, 0) + files.length;
      return {
        id: category,
        category,
        label: meta.label,
        summary: meta.summary,
        severity: highestSeverity(items),
        count: items.length,
        files,
        score,
        confidence: confidenceFor(items),
        steps: meta.steps,
        diagnostics: items
          .toSorted((a, b) => (severityWeight[b.severity] ?? 0) - (severityWeight[a.severity] ?? 0))
          .slice(0, 5),
      };
    })
    .toSorted((a, b) => b.score - a.score);

  const checklist = buildChecklist(rootCauses, normalized, projectResult, runtimeResult);
  const counts = countBySeverity(normalized);

  return {
    summary: {
      total: normalized.length,
      counts,
      affectedFiles: unique(normalized.map((item) => item.filePath)).length,
      repairScore: Math.max(0, 100 - counts.error * 22 - counts.warning * 8 - counts.info * 2),
      patchesAvailable: projectResult?.patches?.length ?? 0,
      patchesApplied: applyResult?.summary?.appliedPatches ?? 0,
    },
    rootCauses,
    checklist,
    diagnostics: normalized,
  };
}

export function createDebugReport(plan, context = {}) {
  const lines = [];
  const timestamp = new Date().toLocaleString();
  const activeFileName = context.activeFile?.fileName || context.activeFile?.name || 'current-file';

  lines.push('# Code Doctor Debug Session Report');
  lines.push('');
  lines.push(`Generated: ${timestamp}`);
  lines.push(`Active file: ${activeFileName}`);
  lines.push(`Mode: ${context.projectResult ? 'project scan' : 'single file'}`);
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push(`- Findings: ${plan.summary.total}`);
  lines.push(`- Errors: ${plan.summary.counts.error}`);
  lines.push(`- Warnings: ${plan.summary.counts.warning}`);
  lines.push(`- Info: ${plan.summary.counts.info}`);
  lines.push(`- Affected files: ${plan.summary.affectedFiles}`);
  lines.push(`- Repair score: ${plan.summary.repairScore}`);
  lines.push(`- Patch previews: ${plan.summary.patchesAvailable}`);
  lines.push(`- Applied patches: ${plan.summary.patchesApplied}`);
  lines.push('');

  lines.push('## Root Causes');
  lines.push('');
  if (plan.rootCauses.length === 0) {
    lines.push('- No active root causes were found.');
  } else {
    plan.rootCauses.forEach((root, index) => {
      lines.push(`${index + 1}. ${root.label}`);
      lines.push(`   - Severity: ${root.severity}`);
      lines.push(`   - Confidence: ${root.confidence}`);
      lines.push(`   - Files: ${root.files.join(', ')}`);
      lines.push(`   - Summary: ${root.summary}`);
    });
  }
  lines.push('');

  lines.push('## Fix Checklist');
  lines.push('');
  plan.checklist.forEach((task) => {
    lines.push(`- [ ] ${task.title}`);
    lines.push(`  - ${task.detail}`);
  });
  lines.push('');

  lines.push('## Diagnostics');
  lines.push('');
  plan.diagnostics.slice(0, 40).forEach((diagnostic) => {
    lines.push(
      `- ${diagnostic.severity.toUpperCase()} ${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column} ${diagnostic.title}`,
    );
    if (diagnostic.message) lines.push(`  - ${diagnostic.message}`);
  });
  lines.push('');

  if (context.runtimeResult) {
    lines.push('## Runtime Result');
    lines.push('');
    lines.push(`- Status: ${context.runtimeResult.status}`);
    lines.push(`- Duration: ${context.runtimeResult.durationMs}ms`);
    lines.push(`- Console events: ${context.runtimeResult.logs?.length ?? 0}`);
    if (context.runtimeResult.error) {
      lines.push(`- Error: ${context.runtimeResult.error.name}: ${context.runtimeResult.error.message}`);
    }
    lines.push('');
  }

  if (context.applyResult) {
    lines.push('## Patch Application');
    lines.push('');
    lines.push(`- Applied patches: ${context.applyResult.summary.appliedPatches}`);
    lines.push(`- Rejected patches: ${context.applyResult.summary.rejectedPatches}`);
    lines.push(`- Changed files: ${context.applyResult.summary.changedFiles}`);
    lines.push(`- Verification score: ${context.applyResult.verification.score}`);
    lines.push('');
  }

  lines.push('## Suggested Order');
  lines.push('');
  plan.rootCauses.slice(0, 4).forEach((root, index) => {
    lines.push(`${index + 1}. ${root.label}`);
  });

  return `${lines.join('\n')}\n`;
}

function makeRuntimeIssue(runtimeResult, activeFile) {
  if (!runtimeResult || runtimeResult.status === 'passed') return null;
  return {
    id: `runtime-${runtimeResult.status}`,
    filePath: activeFile?.fileName || activeFile?.name || 'current-file',
    severity: 'error',
    title: runtimeResult.status === 'timeout' ? 'Runtime timeout' : `${runtimeResult.error?.name || 'Runtime error'}`,
    message: runtimeResult.error?.message || 'Runtime execution did not complete successfully.',
    rule: runtimeResult.status === 'timeout' ? 'runtime-timeout' : 'runtime-error',
    source: 'Runtime sandbox',
    line: 1,
    column: 1,
    category: 'runtime',
    score: 8,
  };
}

function categorizeDiagnostic(diagnostic) {
  const rule = String(diagnostic.rule || '').toLowerCase();
  const source = String(diagnostic.source || '').toLowerCase();
  const title = String(diagnostic.title || '').toLowerCase();

  if (
    rule.includes('syntax') ||
    rule.includes('parser') ||
    rule.includes('json') ||
    rule.includes('mismatched') ||
    rule.includes('unclosed') ||
    title.includes('syntax') ||
    title.includes('invalid json')
  ) {
    return 'syntax';
  }
  if (source.includes('runtime') || rule.includes('runtime')) return 'runtime';
  if (
    rule.includes('eval') ||
    rule.includes('dynamic-code') ||
    rule.includes('raw-html') ||
    rule.includes('inline-event') ||
    title.includes('security')
  ) {
    return 'security';
  }
  if (source.includes('typescript') || /^ts\d+/i.test(rule)) return 'types';
  if (
    rule.includes('assignment') ||
    rule.includes('loop') ||
    rule.includes('equality') ||
    rule.includes('mutation') ||
    rule.includes('key') ||
    rule.includes('cond') ||
    rule.includes('self-assign')
  ) {
    return 'correctness';
  }
  if (
    source.includes('html') ||
    source.includes('css') ||
    rule.includes('viewport') ||
    rule.includes('duplicate-id') ||
    rule.includes('property') ||
    rule.includes('width') ||
    rule.includes('motion')
  ) {
    return 'structure';
  }
  return 'maintenance';
}

function buildChecklist(rootCauses, diagnostics, projectResult, runtimeResult) {
  const tasks = [];

  rootCauses.slice(0, 4).forEach((root) => {
    tasks.push({
      id: `root-${root.id}`,
      title: `Resolve ${root.label.toLowerCase()}`,
      detail: `${root.count} finding${root.count === 1 ? '' : 's'} across ${root.files.length} file${root.files.length === 1 ? '' : 's'}. ${root.steps[0]}`,
      severity: root.severity,
    });
  });

  diagnostics
    .filter((diagnostic) => diagnostic.severity === 'error')
    .slice(0, 5)
    .forEach((diagnostic) => {
      tasks.push({
        id: `diag-${diagnostic.id}`,
        title: `Fix ${diagnostic.title}`,
        detail: `${diagnostic.filePath}:${diagnostic.line}. ${diagnostic.message || 'Open this finding and apply the fix guidance.'}`,
        severity: diagnostic.severity,
      });
    });

  if (projectResult?.patches?.length) {
    tasks.push({
      id: 'patch-review',
      title: 'Review generated patch previews',
      detail: `${projectResult.patches.length} safe mechanical patch${projectResult.patches.length === 1 ? '' : 'es'} available. Approve only the edits you understand.`,
      severity: 'warning',
    });
  }

  if (runtimeResult?.status && runtimeResult.status !== 'passed') {
    tasks.push({
      id: 'runtime-retest',
      title: 'Retest the runtime path',
      detail: 'Run the sandbox again after fixes to confirm the thrown error or timeout is gone.',
      severity: 'error',
    });
  }

  return uniqueBy(tasks, (task) => task.id).slice(0, 10);
}

function groupBy(items, getKey) {
  return items.reduce((groups, item) => {
    const key = getKey(item);
    groups[key] ??= [];
    groups[key].push(item);
    return groups;
  }, {});
}

function countBySeverity(items) {
  return items.reduce(
    (counts, item) => {
      counts[item.severity] += 1;
      return counts;
    },
    { error: 0, warning: 0, info: 0 },
  );
}

function highestSeverity(items) {
  if (items.some((item) => item.severity === 'error')) return 'error';
  if (items.some((item) => item.severity === 'warning')) return 'warning';
  return 'info';
}

function confidenceFor(items) {
  const errors = items.filter((item) => item.severity === 'error').length;
  if (errors >= 2 || items.length >= 4) return 'high';
  if (errors === 1 || items.length >= 2) return 'medium';
  return 'low';
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function uniqueBy(items, getKey) {
  const seen = new Set();
  return items.filter((item) => {
    const key = getKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
