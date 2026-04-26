import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Braces,
  Bug,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileJson,
  FileType,
  Gauge,
  Info,
  ListChecks,
  Paintbrush,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  ScanSearch,
  SearchCheck,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  TerminalSquare,
  WandSparkles,
  X,
} from 'lucide-react';
import { analyzeCode, detectLanguage, languageOptions } from './diagnostics.js';
import { buildRepairPlan, createDebugReport } from './repairPlanner.js';
import { explainRuntimeResult, runJavaScriptSandbox } from './runtimeSandbox.js';
import {
  compareSession,
  createSessionSnapshot,
  loadSessions,
  removeSession,
  saveSession,
} from './sessionStore.js';
import { emptyFile, samples } from './samples.js';

const cn = (...classes) => classes.filter(Boolean).join(' ');
const Editor = lazy(() => import('@monaco-editor/react'));

const monacoLanguages = {
  javascript: 'javascript',
  html: 'html',
  css: 'css',
  json: 'json',
};

const projectApiPath = '/api/analyze-project';
const patchApiPath = '/api/apply-patches';
const projectFileLimit = 180;
const projectFileSizeLimit = 450 * 1024;
const projectExtensions = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'html', 'htm', 'css', 'json']);
const ignoredProjectSegments = new Set(['node_modules', 'dist', 'build', '.git', '.next', 'coverage', '.turbo', '.cache']);

const severityMeta = {
  error: {
    label: 'Error',
    icon: CircleAlert,
    pill: 'border-[#ffccd5] bg-[#fff1f3] text-[#b4233f]',
    marker: 'bg-[#ef476f]',
    monaco: 8,
  },
  warning: {
    label: 'Warning',
    icon: AlertTriangle,
    pill: 'border-[#ffe6a3] bg-[#fff7de] text-[#8a5a00]',
    marker: 'bg-[#ffd166]',
    monaco: 4,
  },
  info: {
    label: 'Info',
    icon: Info,
    pill: 'border-[#c9defd] bg-[#eef5ff] text-[#315fbd]',
    marker: 'bg-[#4f7cff]',
    monaco: 2,
  },
};

function App() {
  const [files, setFiles] = useState(() => [
    { ...samples[0], id: 'sample-react-state-bug' },
    { ...emptyFile, id: 'scratch-main' },
  ]);
  const [activeFileId, setActiveFileId] = useState('sample-react-state-bug');
  const [selectedDiagnosticId, setSelectedDiagnosticId] = useState(null);
  const [analysisPulse, setAnalysisPulse] = useState(0);
  const [copied, setCopied] = useState(false);
  const [isProjectScanning, setIsProjectScanning] = useState(false);
  const [projectResult, setProjectResult] = useState(null);
  const [projectError, setProjectError] = useState('');
  const [projectSourceFiles, setProjectSourceFiles] = useState([]);
  const [selectedProjectDiagnosticId, setSelectedProjectDiagnosticId] = useState(null);
  const [selectedPatchIds, setSelectedPatchIds] = useState(() => new Set());
  const [isApplyingPatches, setIsApplyingPatches] = useState(false);
  const [applyResult, setApplyResult] = useState(null);
  const [selectedPatchId, setSelectedPatchId] = useState(null);
  const [isRuntimeRunning, setIsRuntimeRunning] = useState(false);
  const [runtimeResult, setRuntimeResult] = useState(null);
  const [runtimeLogs, setRuntimeLogs] = useState([]);
  const [checkedRepairIds, setCheckedRepairIds] = useState(() => new Set());
  const [sessions, setSessions] = useState(() => loadSessions());
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [sessionMessage, setSessionMessage] = useState('');
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const projectInputRef = useRef(null);

  const activeFile = files.find((file) => file.id === activeFileId) ?? files[0];

  const analysis = useMemo(
    () =>
      analyzeCode({
        code: activeFile?.code ?? '',
        language: activeFile?.language ?? 'auto',
        fileName: activeFile?.fileName ?? activeFile?.name ?? '',
      }),
    [activeFile?.code, activeFile?.fileName, activeFile?.language, activeFile?.name],
  );

  const diagnostics = analysis.diagnostics;
  const selectedDiagnostic =
    diagnostics.find((diagnostic) => diagnostic.id === selectedDiagnosticId) ??
    diagnostics.find((diagnostic) => diagnostic.severity === 'error') ??
    diagnostics[0];
  const projectDiagnostics = projectResult?.diagnostics ?? [];
  const selectedProjectDiagnostic = projectDiagnostics.find(
    (diagnostic) => projectDiagnosticKey(diagnostic) === selectedProjectDiagnosticId,
  );
  const detailDiagnostic = selectedProjectDiagnostic ?? selectedDiagnostic;
  const detailFileName = selectedProjectDiagnostic?.filePath ?? activeFile.fileName;

  const counts = useMemo(
    () =>
      diagnostics.reduce(
        (summary, diagnostic) => {
          summary[diagnostic.severity] += 1;
          return summary;
        },
        { error: 0, warning: 0, info: 0 },
      ),
    [diagnostics],
  );

  const score = Math.max(0, 100 - counts.error * 28 - counts.warning * 9 - counts.info * 2);
  const monacoLanguage = monacoLanguages[analysis.language] ?? 'javascript';
  const canRunSandbox = analysis.language === 'javascript';
  const runtimeSteps = explainRuntimeResult(runtimeResult);
  const repairPlan = useMemo(
    () =>
      buildRepairPlan({
        activeFile,
        diagnostics,
        projectResult,
        runtimeResult,
        applyResult,
      }),
    [activeFile, diagnostics, projectResult, runtimeResult, applyResult],
  );
  const selectedSession = sessions.find((session) => session.id === selectedSessionId) ?? sessions[0] ?? null;
  const sessionComparison = useMemo(
    () => compareSession(repairPlan, selectedSession),
    [repairPlan, selectedSession],
  );

  useEffect(() => {
    setCheckedRepairIds((current) => {
      const validIds = new Set(repairPlan.checklist.map((task) => task.id));
      return new Set([...current].filter((id) => validIds.has(id)));
    });
  }, [repairPlan.checklist]);

  useEffect(() => {
    setSelectedDiagnosticId(
      diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.id ??
        diagnostics.find((diagnostic) => diagnostic.severity === 'warning')?.id ??
        diagnostics[0]?.id ??
        null,
    );
  }, [activeFileId, diagnostics]);

  useEffect(() => {
    if (!editorRef.current || !monacoRef.current) return;
    const model = editorRef.current.getModel();
    if (!model) return;

    monacoRef.current.editor.setModelMarkers(
      model,
      'code-doctor',
      diagnostics.map((diagnostic) => ({
        severity: severityMeta[diagnostic.severity].monaco,
        message: `${diagnostic.title}: ${diagnostic.message}`,
        startLineNumber: diagnostic.line,
        startColumn: diagnostic.column,
        endLineNumber: diagnostic.line,
        endColumn: diagnostic.column + Math.max(1, diagnostic.message.length),
        code: diagnostic.rule,
        source: diagnostic.source,
      })),
    );
  }, [diagnostics]);

  const updateActiveFile = (patch) => {
    setFiles((current) =>
      current.map((file) => (file.id === activeFile.id ? { ...file, ...patch } : file)),
    );
  };

  const scanProjectFiles = async (fileList) => {
    const selectedFiles = Array.from(fileList ?? [])
      .filter(shouldSendProjectFile)
      .slice(0, projectFileLimit);

    if (selectedFiles.length === 0) {
      setProjectError('Choose a folder with JavaScript, TypeScript, HTML, CSS, or JSON files.');
      return;
    }

    setIsProjectScanning(true);
    setProjectError('');
    setSelectedProjectDiagnosticId(null);
    setSelectedPatchIds(new Set());
    setSelectedPatchId(null);
    setApplyResult(null);

    try {
      const payloadFiles = await Promise.all(
        selectedFiles.map(async (file) => ({
          path: projectRelativePath(file),
          content: await file.text(),
        })),
      );
      setProjectSourceFiles(payloadFiles);

      const response = await fetch(projectApiPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: payloadFiles }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'Project analysis failed.');
      }

      setProjectResult(result);
      setSelectedPatchIds(new Set());
      setSelectedPatchId(result.patches[0]?.id ?? null);
      const firstDiagnostic =
        result.diagnostics.find((diagnostic) => diagnostic.severity === 'error') ??
        result.diagnostics.find((diagnostic) => diagnostic.severity === 'warning') ??
        result.diagnostics[0];
      setSelectedProjectDiagnosticId(firstDiagnostic ? projectDiagnosticKey(firstDiagnostic) : null);
    } catch (error) {
      setProjectResult(null);
      setProjectError(error.message || 'Project analysis failed.');
    } finally {
      setIsProjectScanning(false);
      if (projectInputRef.current) projectInputRef.current.value = '';
    }
  };

  const togglePatch = (patchId) => {
    setSelectedPatchIds((current) => {
      const next = new Set(current);
      if (next.has(patchId)) next.delete(patchId);
      else next.add(patchId);
      return next;
    });
    setSelectedPatchId(patchId);
  };

  const applySelectedPatches = async () => {
    if (selectedPatchIds.size === 0) {
      setProjectError('Select at least one patch before applying fixes.');
      return;
    }

    setIsApplyingPatches(true);
    setProjectError('');

    try {
      const response = await fetch(patchApiPath, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          files: projectSourceFiles,
          patchIds: [...selectedPatchIds],
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'Patch application failed.');
      }

      setApplyResult(result);
      setProjectSourceFiles(result.fixedFiles);
      setFiles((current) =>
        current.map((file) => {
          if (!file.id.startsWith('project-')) return file;
          const filePath = file.id.replace(/^project-/, '');
          const fixedFile = result.fixedFiles.find((item) => item.path === filePath);
          return fixedFile ? { ...file, code: fixedFile.content } : file;
        }),
      );
      setSelectedPatchIds(new Set());
    } catch (error) {
      setApplyResult(null);
      setProjectError(error.message || 'Patch application failed.');
    } finally {
      setIsApplyingPatches(false);
    }
  };

  const downloadFixedProject = async () => {
    const filesToDownload = applyResult?.fixedFiles ?? projectSourceFiles;
    if (!filesToDownload.length) {
      setProjectError('Scan a project before downloading files.');
      return;
    }

    const zip = new JSZip();
    filesToDownload.forEach((file) => {
      zip.file(file.path, file.content);
    });
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = applyResult ? 'code-doctor-fixed-project.zip' : 'code-doctor-scanned-project.zip';
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const runActiveSandbox = async () => {
    if (!canRunSandbox) {
      setRuntimeResult({
        status: 'failed',
        logs: [],
        durationMs: 0,
        error: {
          name: 'UnsupportedLanguage',
          message: 'Runtime sandbox currently supports JavaScript and plain JSX-free snippets only.',
          stack: '',
        },
      });
      return;
    }

    setIsRuntimeRunning(true);
    setRuntimeLogs([]);
    setRuntimeResult(null);

    const result = await runJavaScriptSandbox(activeFile.code, {
      timeoutMs: 1500,
      onLog: (log) => setRuntimeLogs((current) => [...current, log]),
    });
    setRuntimeResult(result);
    setRuntimeLogs(result.logs ?? []);
    setIsRuntimeRunning(false);
  };

  const toggleRepairTask = (taskId) => {
    setCheckedRepairIds((current) => {
      const next = new Set(current);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };

  const downloadDebugReport = () => {
    const report = createDebugReport(repairPlan, {
      activeFile,
      projectResult,
      runtimeResult,
      applyResult,
    });
    const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'code-doctor-debug-report.md';
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const saveCurrentSession = () => {
    try {
      const snapshot = createSessionSnapshot({
        files,
        activeFileId,
        activeFile,
        projectResult,
        projectSourceFiles,
        runtimeResult,
        applyResult,
        repairPlan,
        checkedRepairIds,
      });
      const nextSessions = saveSession(snapshot);
      setSessions(nextSessions);
      setSelectedSessionId(snapshot.id);
      setSessionMessage('Session saved locally.');
    } catch (error) {
      setSessionMessage(error.message || 'Session save failed.');
    }
  };

  const loadSavedSession = (session) => {
    if (!session) return;
    const restoredFiles = session.files?.length ? session.files : [{ ...emptyFile, id: 'scratch-main' }];
    const restoredActiveId = restoredFiles.some((file) => file.id === session.activeFileId)
      ? session.activeFileId
      : restoredFiles[0].id;

    setFiles(restoredFiles);
    setActiveFileId(restoredActiveId);
    setProjectSourceFiles(session.projectSourceFiles ?? []);
    setProjectResult(session.projectResult ?? null);
    setRuntimeResult(session.runtimeResult ?? null);
    setRuntimeLogs(session.runtimeResult?.logs ?? []);
    setApplyResult(session.applyResult ?? null);
    setCheckedRepairIds(new Set(session.checkedRepairIds ?? []));
    setSelectedPatchIds(new Set());
    setSelectedPatchId(session.projectResult?.patches?.[0]?.id ?? null);
    setSelectedProjectDiagnosticId(null);
    setSelectedSessionId(session.id);
    setSessionMessage('Session restored from local history.');
  };

  const deleteSavedSession = (sessionId) => {
    const nextSessions = removeSession(sessionId);
    setSessions(nextSessions);
    if (selectedSessionId === sessionId) {
      setSelectedSessionId(nextSessions[0]?.id ?? null);
    }
    setSessionMessage('Session deleted.');
  };

  const openSample = (sample) => {
    const id = `sample-${sample.id}`;
    setFiles((current) => {
      if (current.some((file) => file.id === id)) return current;
      return [...current, { ...sample, id }];
    });
    setActiveFileId(id);
  };

  const createScratchFile = () => {
    const id = `scratch-${Date.now()}`;
    setFiles((current) => [
      ...current,
      {
        ...emptyFile,
        id,
        name: `Scratch-${current.length + 1}.jsx`,
        fileName: `Scratch-${current.length + 1}.jsx`,
      },
    ]);
    setActiveFileId(id);
  };

  const closeFile = (id) => {
    if (files.length === 1) return;
    const nextFiles = files.filter((file) => file.id !== id);
    setFiles(nextFiles);
    if (id === activeFileId) {
      setActiveFileId(nextFiles[0].id);
    }
  };

  const focusDiagnostic = (diagnostic) => {
    setSelectedProjectDiagnosticId(null);
    setSelectedDiagnosticId(diagnostic.id);
    if (!editorRef.current) return;
    editorRef.current.revealLineInCenter(diagnostic.line);
    editorRef.current.setPosition({ lineNumber: diagnostic.line, column: diagnostic.column });
    editorRef.current.focus();
  };

  const focusProjectDiagnostic = (diagnostic) => {
    const key = projectDiagnosticKey(diagnostic);
    setSelectedProjectDiagnosticId(key);

    const sourceFile = projectSourceFiles.find((file) => file.path === diagnostic.filePath);
    if (sourceFile) {
      const tabId = `project-${diagnostic.filePath}`;
      setFiles((current) => {
        if (current.some((file) => file.id === tabId)) return current;
        return [
          ...current,
          {
            id: tabId,
            name: diagnostic.filePath.split('/').at(-1),
            fileName: diagnostic.filePath,
            language: 'auto',
            summary: 'Imported from project scan.',
            code: sourceFile.content,
          },
        ];
      });
      setActiveFileId(tabId);
    }

    window.setTimeout(() => {
      if (!editorRef.current) return;
      editorRef.current.revealLineInCenter(diagnostic.line);
      editorRef.current.setPosition({ lineNumber: diagnostic.line, column: diagnostic.column });
      editorRef.current.focus();
    }, 80);
  };

  const copyFixPlan = async () => {
    if (!detailDiagnostic) return;
    const text = [
      `${detailDiagnostic.title} (${detailDiagnostic.severity})`,
      `Location: ${detailFileName}:${detailDiagnostic.line}:${detailDiagnostic.column}`,
      `Why: ${detailDiagnostic.explanation}`,
      'Fix:',
      ...detailDiagnostic.fixes.map((fix, index) => `${index + 1}. ${fix}`),
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  const detectedLabel = languageOptions.find((item) => item.id === analysis.language)?.label ?? analysis.language;

  return (
    <div className="min-h-screen text-zinc-950">
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-[#f9fbfb]/95 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1500px] flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-lg bg-zinc-950 text-white shadow-sm">
              <Bug className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight">Code Doctor Studio</h1>
              <p className="text-sm text-zinc-500">Phase 6 persistent debug workbench</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StatusPill icon={CircleAlert} label="Errors" value={counts.error} tone="error" />
            <StatusPill icon={AlertTriangle} label="Warnings" value={counts.warning} tone="warning" />
            <StatusPill icon={Info} label="Info" value={counts.info} tone="info" />
            <div className="flex min-h-10 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold shadow-sm">
              <Gauge className="h-4 w-4 text-[#2a9d8f]" />
              <span>{score}</span>
              <span className="text-zinc-400">score</span>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1500px] gap-4 px-4 py-4 xl:grid-cols-[270px_minmax(0,1fr)_380px]">
        <aside className="space-y-4">
          <Panel>
            <div className="flex items-center justify-between">
              <PanelTitle icon={Sparkles} title="Samples" />
              <button
                type="button"
                onClick={createScratchFile}
                className="grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
                title="New scratch file"
                aria-label="New scratch file"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {samples.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => openSample(sample)}
                  className="w-full rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3 text-left transition hover:border-zinc-400 hover:bg-white"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{sample.name}</span>
                    <ChevronRight className="h-4 w-4 text-zinc-400" />
                  </div>
                  <p className="mt-1 text-xs leading-5 text-zinc-500">{sample.summary}</p>
                </button>
              ))}
            </div>
          </Panel>

          <Panel>
            <PanelTitle icon={ShieldCheck} title="Project Scan" />
            <input
              ref={projectInputRef}
              type="file"
              multiple
              webkitdirectory=""
              className="hidden"
              onChange={(event) => scanProjectFiles(event.target.files)}
            />
            <button
              type="button"
              onClick={() => projectInputRef.current?.click()}
              disabled={isProjectScanning}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-70"
            >
              <ScanSearch className="h-4 w-4" />
              {isProjectScanning ? 'Scanning Project...' : 'Choose Project Folder'}
            </button>

            {projectError && (
              <div className="mt-3 rounded-lg border border-[#ffccd5] bg-[#fff1f3] p-3 text-sm font-medium leading-6 text-[#b4233f]">
                {projectError}
              </div>
            )}

            {projectResult && (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <MiniStat label="Files" value={projectResult.summary.filesAnalyzed} />
                  <MiniStat label="Score" value={projectResult.summary.score} />
                  <MiniStat label="Errors" value={projectResult.summary.counts.error} tone="error" />
                  <MiniStat label="Patches" value={projectResult.patches.length} tone="info" />
                </div>

                <div className="soft-scrollbar max-h-64 space-y-2 overflow-y-auto pr-1">
                  {projectDiagnostics.slice(0, 10).map((diagnostic) => (
                    <ProjectDiagnosticRow
                      key={projectDiagnosticKey(diagnostic)}
                      diagnostic={diagnostic}
                      active={projectDiagnosticKey(diagnostic) === selectedProjectDiagnosticId}
                      onClick={() => focusProjectDiagnostic(diagnostic)}
                    />
                  ))}
                </div>

                {projectResult.patches.length > 0 && (
                  <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-semibold text-zinc-700">Patch approvals</div>
                      <span className="text-xs font-bold text-zinc-400">{selectedPatchIds.size} selected</span>
                    </div>
                    <div className="soft-scrollbar mt-2 max-h-52 space-y-2 overflow-y-auto pr-1">
                      {projectResult.patches.map((patch) => (
                        <PatchApprovalCard
                          key={patch.id}
                          patch={patch}
                          selected={selectedPatchIds.has(patch.id)}
                          active={selectedPatchId === patch.id}
                          onToggle={() => togglePatch(patch.id)}
                        />
                      ))}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={applySelectedPatches}
                        disabled={isApplyingPatches || selectedPatchIds.size === 0}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#2a9d8f] px-3 text-sm font-semibold text-white transition hover:bg-[#218278] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {isApplyingPatches ? 'Applying' : 'Apply'}
                      </button>
                      <button
                        type="button"
                        onClick={downloadFixedProject}
                        className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
                      >
                        <Download className="h-4 w-4" />
                        Download
                      </button>
                    </div>
                  </div>
                )}

                {applyResult && (
                  <div className="rounded-lg border border-[#bde8db] bg-[#effaf6] p-3 text-sm leading-6 text-[#1f7a55]">
                    <div className="font-bold">
                      Applied {applyResult.summary.appliedPatches} patch{applyResult.summary.appliedPatches === 1 ? '' : 'es'} across {applyResult.summary.changedFiles} file{applyResult.summary.changedFiles === 1 ? '' : 's'}.
                    </div>
                    <div className="text-xs font-semibold opacity-80">
                      Verification score {applyResult.verification.score}, {applyResult.verification.diagnostics} finding{applyResult.verification.diagnostics === 1 ? '' : 's'} remain.
                    </div>
                  </div>
                )}
              </div>
            )}
          </Panel>

          <Panel>
            <div className="flex items-center justify-between gap-3">
              <PanelTitle icon={ListChecks} title="Session History" />
              <button
                type="button"
                onClick={saveCurrentSession}
                className="flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                Save
              </button>
            </div>
            <SessionHistoryPanel
              sessions={sessions}
              activeSessionId={selectedSession?.id}
              comparison={sessionComparison}
              message={sessionMessage}
              onSelect={setSelectedSessionId}
              onLoad={loadSavedSession}
              onDelete={deleteSavedSession}
            />
          </Panel>

          <Panel>
            <PanelTitle icon={ShieldCheck} title="Phase 6 Scope" />
            <div className="mt-3 space-y-3 text-sm text-zinc-600">
              <ScopeItem icon={CheckCircle2} text="Local parser diagnostics for JS, JSX, HTML, CSS, and JSON." />
              <ScopeItem icon={SearchCheck} text="Saved debug sessions with restore and timeline history." />
              <ScopeItem icon={PanelRight} text="Before and after comparison against the selected saved session." />
              <ScopeItem icon={Settings2} text="Exportable debug reports and downloadable fixed projects." />
            </div>
          </Panel>
        </aside>

        <section className="min-w-0 rounded-lg border border-zinc-200 bg-white shadow-sm">
          <div className="border-b border-zinc-200 px-3 pt-3">
            <div className="soft-scrollbar flex gap-2 overflow-x-auto pb-3">
              {files.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => setActiveFileId(file.id)}
                  className={cn(
                    'group flex h-10 min-w-40 items-center justify-between gap-2 rounded-lg border px-3 text-sm font-semibold transition',
                    file.id === activeFile.id
                      ? 'border-zinc-950 bg-zinc-950 text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-400 hover:bg-white',
                  )}
                >
                  <span className="truncate">{file.name}</span>
                  {files.length > 1 && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(event) => {
                        event.stopPropagation();
                        closeFile(file.id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          closeFile(file.id);
                        }
                      }}
                      className={cn(
                        'grid h-6 w-6 place-items-center rounded-md transition',
                        file.id === activeFile.id ? 'hover:bg-white/15' : 'hover:bg-zinc-200',
                      )}
                      aria-label={`Close ${file.name}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 border-b border-zinc-200 p-3 lg:grid-cols-[minmax(0,1fr)_190px_140px_150px_150px]">
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 bg-[#fbfcfd] px-3 text-sm">
              <FileCode2 className="h-4 w-4 text-zinc-500" />
              <input
                value={activeFile.fileName}
                onChange={(event) => {
                  const fileName = event.target.value;
                  updateActiveFile({ fileName, name: fileName || 'Untitled' });
                }}
                className="min-w-0 flex-1 bg-transparent font-semibold outline-none"
                aria-label="File name"
              />
            </label>

            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-200 bg-[#fbfcfd] px-3 text-sm">
              {languageIcon(activeFile.language)}
              <select
                value={activeFile.language}
                onChange={(event) => updateActiveFile({ language: event.target.value })}
                className="min-w-0 flex-1 bg-transparent font-semibold outline-none"
                aria-label="Language"
              >
                {languageOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => setAnalysisPulse((current) => current + 1)}
              className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#2a9d8f] px-4 text-sm font-semibold text-white transition hover:bg-[#218278] active:scale-[0.99]"
            >
              <ScanSearch className="h-4 w-4" />
              Analyze
            </button>

            <button
              type="button"
              onClick={runActiveSandbox}
              disabled={isRuntimeRunning}
              className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-zinc-950 px-4 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-70"
              title={canRunSandbox ? 'Run in sandbox' : 'Only JavaScript can run in Phase 4 sandbox'}
            >
              <Play className="h-4 w-4" />
              {isRuntimeRunning ? 'Running' : 'Run'}
            </button>
          </div>

          <div className="grid gap-3 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-[#f7fafb] px-3 py-2 text-sm">
              <div className="flex items-center gap-2 font-semibold text-zinc-600">
                <WandSparkles className="h-4 w-4 text-[#4f7cff]" />
                Detected as {detectedLabel}
              </div>
              <div className="text-xs font-medium text-zinc-500">
                {diagnostics.length} finding{diagnostics.length === 1 ? '' : 's'} from local static analysis
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-zinc-200">
              <Suspense
                fallback={
                  <div className="grid h-[min(66vh,680px)] min-h-[420px] place-items-center bg-[#1e1e1e] text-sm font-semibold text-zinc-300">
                    Loading editor...
                  </div>
                }
              >
                <Editor
                  key={`${activeFile.id}-${monacoLanguage}`}
                  height="min(66vh, 680px)"
                  language={monacoLanguage}
                  value={activeFile.code}
                  theme="vs-dark"
                  onChange={(value) => updateActiveFile({ code: value ?? '' })}
                  onMount={(editor, monaco) => {
                    editorRef.current = editor;
                    monacoRef.current = monaco;
                  }}
                  options={{
                    automaticLayout: true,
                    cursorSmoothCaretAnimation: 'on',
                    fontFamily: 'JetBrains Mono, Consolas, monospace',
                    fontLigatures: true,
                    fontSize: 14,
                    formatOnPaste: true,
                    minimap: { enabled: false },
                    padding: { top: 16, bottom: 16 },
                    scrollBeyondLastLine: false,
                    smoothScrolling: true,
                    tabSize: 2,
                    wordWrap: 'on',
                  }}
                />
              </Suspense>
            </div>
          </div>
        </section>

        <aside className="space-y-4">
          <Panel>
            <div className="flex items-center justify-between gap-3">
              <PanelTitle icon={Sparkles} title="Repair Plan" />
              <button
                type="button"
                onClick={downloadDebugReport}
                className="flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
              >
                <Download className="h-4 w-4" />
                Report
              </button>
            </div>
            <RepairPlanPanel
              plan={repairPlan}
              checkedIds={checkedRepairIds}
              onToggleTask={toggleRepairTask}
            />
          </Panel>

          <Panel>
            <div className="flex items-center justify-between gap-3">
              <PanelTitle icon={TerminalSquare} title="Runtime Sandbox" />
              <RuntimeBadge result={runtimeResult} running={isRuntimeRunning} />
            </div>
            <RuntimePanel
              result={runtimeResult}
              logs={runtimeLogs}
              steps={runtimeSteps}
              canRun={canRunSandbox}
              running={isRuntimeRunning}
            />
          </Panel>

          {projectResult?.patches?.length > 0 && (
            <Panel>
              <div className="flex items-center justify-between gap-3">
                <PanelTitle icon={CheckCircle2} title="Diff Preview" />
                <button
                  type="button"
                  onClick={() => {
                    const allPatchIds = projectResult.patches.map((patch) => patch.id);
                    setSelectedPatchIds((current) =>
                      current.size === allPatchIds.length ? new Set() : new Set(allPatchIds),
                    );
                  }}
                  className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-600 transition hover:border-zinc-400"
                >
                  {selectedPatchIds.size === projectResult.patches.length ? 'Reject All' : 'Approve All'}
                </button>
              </div>
              <PatchDiffPreview patch={projectResult.patches.find((patch) => patch.id === selectedPatchId) ?? projectResult.patches[0]} />
            </Panel>
          )}

          <Panel className={cn('diagnostic-pulse', analysisPulse && 'diagnostic-pulse')}>
            <div className="flex items-center justify-between gap-3">
              <PanelTitle icon={ListChecks} title="Diagnostics" />
              <button
                type="button"
                onClick={() => setAnalysisPulse((current) => current + 1)}
                className="grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
                title="Refresh analysis"
                aria-label="Refresh analysis"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>

            <div className="soft-scrollbar mt-3 max-h-[380px] space-y-2 overflow-y-auto pr-1">
              {diagnostics.map((diagnostic) => (
                <DiagnosticButton
                  key={diagnostic.id}
                  diagnostic={diagnostic}
                  active={diagnostic.id === selectedDiagnostic?.id}
                  onClick={() => focusDiagnostic(diagnostic)}
                />
              ))}
            </div>
          </Panel>

          <Panel>
            <div className="flex items-center justify-between gap-3">
              <PanelTitle icon={WandSparkles} title="Explain and Fix" />
              <button
                type="button"
                onClick={copyFixPlan}
                className="flex h-9 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50"
              >
                <Copy className="h-4 w-4" />
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            {detailDiagnostic ? (
              <div className="mt-4 space-y-4">
                <div
                  className={cn(
                    'rounded-lg border p-3',
                    severityMeta[detailDiagnostic.severity].pill,
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-bold">
                    {severityIcon(detailDiagnostic.severity)}
                    {detailDiagnostic.title}
                  </div>
                  <p className="mt-2 text-sm leading-6">{detailDiagnostic.message}</p>
                  <p className="mt-2 text-xs font-semibold uppercase tracking-wide opacity-75">
                    {detailFileName}:{detailDiagnostic.line}:{detailDiagnostic.column}
                  </p>
                </div>

                <InfoBlock title="Why it matters" text={detailDiagnostic.explanation} />

                <div>
                  <h3 className="text-sm font-semibold text-zinc-700">Fix ways</h3>
                  <div className="mt-2 space-y-2">
                    {detailDiagnostic.fixes.map((fix, index) => (
                      <div
                        key={`${detailDiagnostic.id}-${index}`}
                        className="flex gap-2 rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3 text-sm leading-6 text-zinc-600"
                      >
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-zinc-950 text-xs font-bold text-white">
                          {index + 1}
                        </span>
                        <span>{fix}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm text-zinc-500">Select a diagnostic to see a focused explanation.</p>
            )}
          </Panel>
        </aside>
      </main>
    </div>
  );
}

function Panel({ children, className }) {
  return <div className={cn('rounded-lg border border-zinc-200 bg-white p-4 shadow-sm', className)}>{children}</div>;
}

function PanelTitle({ icon: Icon, title }) {
  return (
    <div className="flex items-center gap-2">
      <Icon className="h-5 w-5 text-zinc-500" />
      <h2 className="text-base font-semibold">{title}</h2>
    </div>
  );
}

function StatusPill({ icon: Icon, label, value, tone }) {
  return (
    <div className={cn('flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold shadow-sm', severityMeta[tone].pill)}>
      <Icon className="h-4 w-4" />
      <span>{value}</span>
      <span className="hidden sm:inline">{label}</span>
    </div>
  );
}

function SessionHistoryPanel({ sessions, activeSessionId, comparison, message, onSelect, onLoad, onDelete }) {
  return (
    <div className="mt-3 space-y-3">
      {message && (
        <div className="rounded-lg border border-[#c9defd] bg-[#eef5ff] p-3 text-sm font-semibold text-[#315fbd]">
          {message}
        </div>
      )}

      {comparison && (
        <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3">
          <div className="mb-2 text-sm font-semibold text-zinc-700">Comparison</div>
          <div className="grid grid-cols-2 gap-2">
            <MiniStat label="Score" value={signedNumber(comparison.scoreDelta)} tone={comparison.scoreDelta >= 0 ? 'info' : 'warning'} />
            <MiniStat label="Errors" value={signedNumber(comparison.delta.error)} tone={comparison.delta.error > 0 ? 'error' : 'info'} />
            <MiniStat label="Resolved" value={comparison.resolvedCount} tone="info" />
            <MiniStat label="New" value={comparison.introducedCount} tone={comparison.introducedCount > 0 ? 'warning' : undefined} />
          </div>
          {comparison.sharedRootCauses.length > 0 && (
            <p className="mt-2 text-xs leading-5 text-zinc-500">
              Still active: {comparison.sharedRootCauses.slice(0, 2).join(', ')}
            </p>
          )}
        </div>
      )}

      <div className="soft-scrollbar max-h-72 space-y-2 overflow-y-auto pr-1">
        {sessions.length === 0 && (
          <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3 text-sm leading-6 text-zinc-500">
            No saved sessions yet. Save the current workbench to create a restore point.
          </div>
        )}
        {sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            active={session.id === activeSessionId}
            onSelect={() => onSelect(session.id)}
            onLoad={() => onLoad(session)}
            onDelete={() => onDelete(session.id)}
          />
        ))}
      </div>
    </div>
  );
}

function SessionRow({ session, active, onSelect, onLoad, onDelete }) {
  const counts = session.repairSummary?.counts ?? { error: 0, warning: 0, info: 0 };

  return (
    <div className={cn('rounded-lg border p-3 transition', active ? 'border-zinc-950 bg-zinc-950 text-white' : 'border-zinc-200 bg-[#fbfcfd] text-zinc-700')}>
      <button type="button" onClick={onSelect} className="w-full text-left">
        <div className="truncate text-sm font-bold">{session.title}</div>
        <div className={cn('mt-1 text-xs font-semibold', active ? 'text-zinc-400' : 'text-zinc-400')}>
          {formatSessionDate(session.updatedAt)}
        </div>
        <div className={cn('mt-2 flex flex-wrap gap-2 text-xs font-bold', active ? 'text-zinc-300' : 'text-zinc-500')}>
          <span>{counts.error} err</span>
          <span>{counts.warning} warn</span>
          <span>{session.repairSummary?.repairScore ?? 0} score</span>
        </div>
      </button>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onLoad}
          className={cn(
            'min-h-9 rounded-lg px-3 text-xs font-bold transition',
            active ? 'bg-white text-zinc-950 hover:bg-zinc-100' : 'border border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400',
          )}
        >
          Restore
        </button>
        <button
          type="button"
          onClick={onDelete}
          className={cn(
            'flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 text-xs font-bold transition',
            active ? 'bg-white/10 text-white hover:bg-white/15' : 'border border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400',
          )}
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </button>
      </div>
    </div>
  );
}

function RepairPlanPanel({ plan, checkedIds, onToggleTask }) {
  const completed = plan.checklist.filter((task) => checkedIds.has(task.id)).length;
  const total = plan.checklist.length;

  return (
    <div className="mt-3 space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <MiniStat label="Score" value={plan.summary.repairScore} />
        <MiniStat label="Files" value={plan.summary.affectedFiles} />
        <MiniStat label="Tasks" value={`${completed}/${total}`} tone={completed === total && total > 0 ? 'info' : undefined} />
      </div>

      <div>
        <div className="mb-2 text-sm font-semibold text-zinc-700">Likely root causes</div>
        <div className="space-y-2">
          {plan.rootCauses.length === 0 && (
            <div className="rounded-lg border border-[#bde8db] bg-[#effaf6] p-3 text-sm leading-6 text-[#1f7a55]">
              No active root causes found. Keep running project scans and runtime checks as the code changes.
            </div>
          )}
          {plan.rootCauses.slice(0, 3).map((root, index) => (
            <RootCauseCard key={root.id} root={root} index={index} />
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-zinc-700">Fix checklist</span>
          <span className="text-xs font-bold text-zinc-400">{total} item{total === 1 ? '' : 's'}</span>
        </div>
        <div className="soft-scrollbar max-h-64 space-y-2 overflow-y-auto pr-1">
          {plan.checklist.map((task) => (
            <RepairTaskRow
              key={task.id}
              task={task}
              checked={checkedIds.has(task.id)}
              onToggle={() => onToggleTask(task.id)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function RootCauseCard({ root, index }) {
  return (
    <div className={cn('rounded-lg border p-3', severityMeta[root.severity]?.pill ?? 'border-zinc-200 bg-[#fbfcfd] text-zinc-700')}>
      <div className="flex items-start gap-3">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-white/70 text-xs font-black">
          {index + 1}
        </span>
        <div className="min-w-0">
          <div className="text-sm font-bold">{root.label}</div>
          <p className="mt-1 text-xs leading-5 opacity-80">{root.summary}</p>
          <div className="mt-2 text-xs font-bold opacity-70">
            {root.count} finding{root.count === 1 ? '' : 's'} - {root.confidence} confidence
          </div>
        </div>
      </div>
    </div>
  );
}

function RepairTaskRow({ task, checked, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'w-full rounded-lg border p-3 text-left transition',
        checked ? 'border-[#bde8db] bg-[#effaf6] text-[#1f7a55]' : 'border-zinc-200 bg-[#fbfcfd] text-zinc-700 hover:border-zinc-400',
      )}
    >
      <div className="flex gap-3">
        <span
          className={cn(
            'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[9px] font-black',
            checked ? 'border-[#2a9d8f] bg-[#2a9d8f] text-white' : 'border-zinc-300 bg-white text-transparent',
          )}
        >
          ok
        </span>
        <div className="min-w-0">
          <div className={cn('text-sm font-bold', checked && 'line-through')}>{task.title}</div>
          <p className="mt-1 text-xs leading-5 opacity-75">{task.detail}</p>
        </div>
      </div>
    </button>
  );
}

function RuntimeBadge({ result, running }) {
  if (running) {
    return <span className="rounded-md border border-[#c9defd] bg-[#eef5ff] px-2 py-1 text-xs font-bold text-[#315fbd]">running</span>;
  }
  if (!result) {
    return <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs font-bold text-zinc-500">idle</span>;
  }
  if (result.status === 'passed') {
    return <span className="rounded-md border border-[#bde8db] bg-[#effaf6] px-2 py-1 text-xs font-bold text-[#1f7a55]">passed</span>;
  }
  if (result.status === 'timeout') {
    return <span className="rounded-md border border-[#ffe6a3] bg-[#fff7de] px-2 py-1 text-xs font-bold text-[#8a5a00]">timeout</span>;
  }
  return <span className="rounded-md border border-[#ffccd5] bg-[#fff1f3] px-2 py-1 text-xs font-bold text-[#b4233f]">failed</span>;
}

function RuntimePanel({ result, logs, steps, canRun, running }) {
  const visibleLogs = running ? logs : result?.logs ?? logs;

  return (
    <div className="mt-3 space-y-3">
      {!canRun && (
        <div className="rounded-lg border border-[#ffe6a3] bg-[#fff7de] p-3 text-sm leading-6 text-[#8a5a00]">
          Runtime execution supports JavaScript snippets. HTML, CSS, JSON, TypeScript, and JSX are still analyzed statically.
        </div>
      )}

      {result && (
        <div className="grid grid-cols-2 gap-2">
          <MiniStat label="Status" value={result.status} tone={result.status === 'passed' ? 'info' : result.status === 'failed' ? 'error' : 'warning'} />
          <MiniStat label="Time" value={`${result.durationMs}ms`} />
        </div>
      )}

      <div className="rounded-lg border border-zinc-200 bg-[#111316] p-3">
        <div className="flex items-center justify-between gap-3 text-xs font-bold uppercase tracking-wide text-zinc-400">
          <span>Console</span>
          <span>{visibleLogs.length} event{visibleLogs.length === 1 ? '' : 's'}</span>
        </div>
        <div className="soft-scrollbar mt-3 max-h-44 space-y-2 overflow-y-auto">
          {visibleLogs.length === 0 && (
            <div className="rounded-md bg-white/5 px-3 py-2 text-sm font-medium text-zinc-400">
              Console output will appear here after running code.
            </div>
          )}
          {visibleLogs.map((log, index) => (
            <RuntimeLog key={`${log.elapsedMs}-${index}`} log={log} />
          ))}
        </div>
      </div>

      {result?.error && (
        <div className="rounded-lg border border-[#ffccd5] bg-[#fff1f3] p-3">
          <div className="text-sm font-bold text-[#b4233f]">
            {result.error.name}: {result.error.message}
          </div>
          {result.error.stack && (
            <pre className="soft-scrollbar mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded-md bg-white/70 p-2 text-xs leading-5 text-[#7a1c31]">
              {result.error.stack}
            </pre>
          )}
        </div>
      )}

      <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3">
        <div className="text-sm font-semibold text-zinc-700">Runtime explanation</div>
        <div className="mt-2 space-y-2">
          {steps.map((step, index) => (
            <div key={`${step}-${index}`} className="flex gap-2 text-sm leading-6 text-zinc-600">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-zinc-950 text-xs font-bold text-white">
                {index + 1}
              </span>
              <span>{step}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function RuntimeLog({ log }) {
  const tone =
    log.level === 'error'
      ? 'text-[#ff8fa3]'
      : log.level === 'warn'
        ? 'text-[#ffd166]'
        : 'text-[#a7c7ff]';

  return (
    <div className="rounded-md bg-white/5 px-3 py-2 font-mono text-xs leading-5 text-zinc-200">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className={cn('font-bold', tone)}>{log.level}</span>
        <span className="text-zinc-500">{log.elapsedMs}ms</span>
      </div>
      <div className="whitespace-pre-wrap">
        {log.args.map((arg) => arg.value).join(' ')}
      </div>
    </div>
  );
}

function MiniStat({ label, value, tone }) {
  return (
    <div className={cn('rounded-lg border bg-[#fbfcfd] px-3 py-2', tone ? severityMeta[tone].pill : 'border-zinc-200 text-zinc-700')}>
      <div className="text-lg font-bold tabular-nums">{value}</div>
      <div className="text-xs font-semibold uppercase tracking-wide opacity-70">{label}</div>
    </div>
  );
}

function ProjectDiagnosticRow({ diagnostic, active, onClick }) {
  const meta = severityMeta[diagnostic.severity];
  const Icon = meta.icon;

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full rounded-lg border p-3 text-left transition',
        active ? 'border-zinc-950 bg-zinc-950 text-white' : 'border-zinc-200 bg-[#fbfcfd] text-zinc-700 hover:border-zinc-400 hover:bg-white',
      )}
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0">
          <div className="truncate text-xs font-bold">{diagnostic.filePath}</div>
          <div className={cn('mt-1 line-clamp-2 text-xs leading-5', active ? 'text-zinc-300' : 'text-zinc-500')}>
            {diagnostic.title}
          </div>
          <div className={cn('mt-1 text-xs font-semibold', active ? 'text-zinc-400' : 'text-zinc-400')}>
            line {diagnostic.line}, {diagnostic.source}
          </div>
        </div>
      </div>
    </button>
  );
}

function PatchApprovalCard({ patch, selected, active, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'w-full rounded-lg border p-3 text-left transition',
        active ? 'border-zinc-950' : 'border-zinc-200',
        selected ? 'bg-white text-zinc-800' : 'bg-zinc-50 text-zinc-500',
      )}
    >
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[10px] font-black',
            selected ? 'border-[#2a9d8f] bg-[#2a9d8f] text-white' : 'border-zinc-300 bg-white text-transparent',
          )}
        >
          ok
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-bold">{patch.filePath}</div>
          <div className="mt-1 text-sm font-semibold leading-5">{patch.title}</div>
          <div className="mt-1 text-xs font-semibold text-zinc-400">
            line {patch.line}, {patch.confidence} confidence
          </div>
        </div>
      </div>
    </button>
  );
}

function PatchDiffPreview({ patch }) {
  if (!patch) {
    return <p className="mt-3 text-sm text-zinc-500">Select a patch to preview the exact change.</p>;
  }

  return (
    <div className="mt-3 space-y-3">
      <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3">
        <div className="truncate text-xs font-bold text-zinc-500">{patch.filePath}</div>
        <div className="mt-1 text-sm font-semibold text-zinc-800">{patch.title}</div>
        <div className="mt-1 text-xs font-semibold text-zinc-400">
          {patch.operation} - line {patch.line} - {patch.confidence}
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-zinc-200 text-xs">
        <DiffLine tone="remove" label="Before" text={patch.before || '(insert new line)'} />
        <DiffLine tone="add" label="After" text={patch.after || '(remove line)'} />
      </div>

      <p className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3 text-sm leading-6 text-zinc-600">
        {patch.description}
      </p>
    </div>
  );
}

function DiffLine({ tone, label, text }) {
  return (
    <div className={cn('grid grid-cols-[72px_minmax(0,1fr)] border-b border-zinc-200 last:border-b-0', tone === 'remove' ? 'bg-[#fff1f3]' : 'bg-[#effaf6]')}>
      <div className={cn('px-3 py-2 font-bold', tone === 'remove' ? 'text-[#b4233f]' : 'text-[#1f7a55]')}>{label}</div>
      <pre className="soft-scrollbar overflow-x-auto whitespace-pre-wrap px-3 py-2 font-mono leading-5 text-zinc-700">{text}</pre>
    </div>
  );
}

function DiagnosticButton({ diagnostic, active, onClick }) {
  const meta = severityMeta[diagnostic.severity];
  const Icon = meta.icon;

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full rounded-lg border p-3 text-left transition',
        active ? 'border-zinc-950 bg-zinc-950 text-white' : 'border-zinc-200 bg-[#fbfcfd] text-zinc-700 hover:border-zinc-400 hover:bg-white',
      )}
    >
      <div className="flex items-start gap-3">
        <span className={cn('mt-1 h-2.5 w-2.5 shrink-0 rounded-full', meta.marker)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate text-sm font-bold">{diagnostic.title}</span>
          </div>
          <p className={cn('mt-1 line-clamp-2 text-xs leading-5', active ? 'text-zinc-300' : 'text-zinc-500')}>
            {diagnostic.message}
          </p>
          <p className={cn('mt-2 text-xs font-semibold', active ? 'text-zinc-400' : 'text-zinc-400')}>
            line {diagnostic.line}, col {diagnostic.column}
          </p>
        </div>
      </div>
    </button>
  );
}

function InfoBlock({ title, text }) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-[#fbfcfd] p-3">
      <h3 className="text-sm font-semibold text-zinc-700">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-zinc-600">{text}</p>
    </div>
  );
}

function ScopeItem({ icon: Icon, text }) {
  return (
    <div className="flex gap-2">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[#2a9d8f]" />
      <span className="leading-6">{text}</span>
    </div>
  );
}

function severityIcon(severity) {
  const Icon = severityMeta[severity].icon;
  return <Icon className="h-4 w-4" />;
}

function languageIcon(language) {
  const className = 'h-4 w-4 text-zinc-500';
  if (language === 'html') return <FileType className={className} />;
  if (language === 'css') return <Paintbrush className={className} />;
  if (language === 'json') return <FileJson className={className} />;
  if (language === 'auto') return <Sparkles className={className} />;
  if (detectLanguage('', '') === 'javascript') return <Braces className={className} />;
  return <Code2 className={className} />;
}

function shouldSendProjectFile(file) {
  const path = projectRelativePath(file);
  const parts = path.split('/');
  if (parts.some((part) => ignoredProjectSegments.has(part))) return false;
  if (file.size > projectFileSizeLimit) return false;
  const extension = path.split('.').pop()?.toLowerCase();
  return extension ? projectExtensions.has(extension) : false;
}

function projectRelativePath(file) {
  return (file.webkitRelativePath || file.name || 'untitled')
    .replaceAll('\\', '/')
    .split('/')
    .filter(Boolean)
    .join('/');
}

function projectDiagnosticKey(diagnostic) {
  return `${diagnostic.filePath}:${diagnostic.id}:${diagnostic.line}:${diagnostic.column}`;
}

function signedNumber(value) {
  if (value > 0) return `+${value}`;
  return String(value);
}

function formatSessionDate(timestamp) {
  if (!timestamp) return 'unsaved time';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export default App;
