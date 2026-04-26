const storageKey = 'code-doctor.sessions.v1';
const maxSessions = 12;
const maxTextBytes = 900_000;
const maxProjectTextBytes = 1_200_000;

export function loadSessions() {
  if (!canUseStorage()) return [];
  try {
    const sessions = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(sessions)
      ? sessions.toSorted((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      : [];
  } catch {
    return [];
  }
}

export function saveSession(snapshot) {
  if (!canUseStorage()) {
    throw new Error('Browser storage is not available.');
  }

  const current = loadSessions();
  const next = [
    snapshot,
    ...current.filter((session) => session.id !== snapshot.id),
  ].slice(0, maxSessions);

  localStorage.setItem(storageKey, JSON.stringify(next));
  return next;
}

export function removeSession(sessionId) {
  if (!canUseStorage()) return [];
  const next = loadSessions().filter((session) => session.id !== sessionId);
  localStorage.setItem(storageKey, JSON.stringify(next));
  return next;
}

export function createSessionSnapshot({
  files,
  activeFileId,
  activeFile,
  projectResult,
  projectSourceFiles,
  runtimeResult,
  applyResult,
  repairPlan,
  checkedRepairIds,
}) {
  const now = Date.now();
  const projectName = inferProjectName(projectSourceFiles);
  const title = projectName || activeFile?.fileName || activeFile?.name || 'Code Doctor Session';
  const diagnostics = repairPlan.diagnostics.slice(0, 250).map(compactDiagnostic);

  return {
    id: `session-${now}`,
    title,
    createdAt: now,
    updatedAt: now,
    activeFileId,
    files: compactFiles(files, maxTextBytes),
    projectSourceFiles: compactFiles(projectSourceFiles, maxProjectTextBytes),
    projectResult: compactProjectResult(projectResult),
    runtimeResult: compactRuntimeResult(runtimeResult),
    applyResult: compactApplyResult(applyResult),
    checkedRepairIds: [...checkedRepairIds],
    repairSummary: repairPlan.summary,
    rootCauses: repairPlan.rootCauses.map((root) => ({
      id: root.id,
      label: root.label,
      severity: root.severity,
      count: root.count,
      confidence: root.confidence,
      files: root.files,
    })),
    checklist: repairPlan.checklist,
    diagnostics,
  };
}

export function compareSession(currentPlan, session) {
  if (!session) return null;

  const currentCounts = currentPlan.summary.counts;
  const savedCounts = session.repairSummary?.counts ?? { error: 0, warning: 0, info: 0 };
  const currentFingerprints = new Set(currentPlan.diagnostics.map(fingerprintDiagnostic));
  const savedFingerprints = new Set((session.diagnostics ?? []).map(fingerprintDiagnostic));
  const resolved = [...savedFingerprints].filter((fingerprint) => !currentFingerprints.has(fingerprint));
  const introduced = [...currentFingerprints].filter((fingerprint) => !savedFingerprints.has(fingerprint));

  return {
    savedAt: session.updatedAt,
    currentCounts,
    savedCounts,
    delta: {
      error: currentCounts.error - savedCounts.error,
      warning: currentCounts.warning - savedCounts.warning,
      info: currentCounts.info - savedCounts.info,
      total: currentPlan.summary.total - (session.repairSummary?.total ?? 0),
    },
    resolvedCount: resolved.length,
    introducedCount: introduced.length,
    savedScore: session.repairSummary?.repairScore ?? 0,
    currentScore: currentPlan.summary.repairScore,
    scoreDelta: currentPlan.summary.repairScore - (session.repairSummary?.repairScore ?? 0),
    sharedRootCauses: currentPlan.rootCauses
      .filter((root) => (session.rootCauses ?? []).some((savedRoot) => savedRoot.id === root.id))
      .map((root) => root.label),
    resolvedExamples: (session.diagnostics ?? [])
      .filter((diagnostic) => resolved.includes(fingerprintDiagnostic(diagnostic)))
      .slice(0, 4),
    introducedExamples: currentPlan.diagnostics
      .filter((diagnostic) => introduced.includes(fingerprintDiagnostic(diagnostic)))
      .slice(0, 4),
  };
}

function compactFiles(files = [], byteBudget) {
  let used = 0;
  const compacted = [];

  for (const file of files) {
    const code = typeof file.code === 'string' ? file.code : file.content;
    const content = typeof code === 'string' ? code : '';
    const size = bytes(content);
    if (used + size > byteBudget) {
      compacted.push({
        ...file,
        code: '',
        content: '',
        omittedContent: true,
      });
      continue;
    }
    used += size;
    compacted.push({ ...file });
  }

  return compacted;
}

function compactProjectResult(projectResult) {
  if (!projectResult) return null;
  return {
    ok: projectResult.ok,
    summary: projectResult.summary,
    diagnostics: (projectResult.diagnostics ?? []).slice(0, 250),
    patches: (projectResult.patches ?? []).slice(0, 80),
    skippedFiles: (projectResult.skippedFiles ?? []).slice(0, 60),
  };
}

function compactRuntimeResult(runtimeResult) {
  if (!runtimeResult) return null;
  return {
    status: runtimeResult.status,
    durationMs: runtimeResult.durationMs,
    returnValue: runtimeResult.returnValue,
    error: runtimeResult.error,
    logs: (runtimeResult.logs ?? []).slice(0, 80),
  };
}

function compactApplyResult(applyResult) {
  if (!applyResult) return null;
  return {
    summary: applyResult.summary,
    verification: applyResult.verification,
    appliedPatches: applyResult.appliedPatches,
    rejectedPatches: applyResult.rejectedPatches,
    changedFiles: applyResult.changedFiles?.map((file) => ({
      path: file.path,
      changed: file.changed,
    })),
  };
}

function compactDiagnostic(diagnostic) {
  return {
    id: diagnostic.id,
    filePath: diagnostic.filePath,
    severity: diagnostic.severity,
    title: diagnostic.title,
    message: diagnostic.message,
    rule: diagnostic.rule,
    source: diagnostic.source,
    line: diagnostic.line,
    column: diagnostic.column,
    category: diagnostic.category,
  };
}

function fingerprintDiagnostic(diagnostic) {
  return [
    diagnostic.filePath,
    diagnostic.rule,
    diagnostic.title,
    diagnostic.line,
    diagnostic.column,
  ].join('|');
}

function inferProjectName(projectSourceFiles = []) {
  const firstPath = projectSourceFiles[0]?.path;
  if (!firstPath || !firstPath.includes('/')) return '';
  return firstPath.split('/')[0];
}

function bytes(value) {
  return new Blob([value]).size;
}

function canUseStorage() {
  try {
    return typeof localStorage !== 'undefined';
  } catch {
    return false;
  }
}
