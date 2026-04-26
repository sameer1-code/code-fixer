const defaultTimeoutMs = 1500;

export function runJavaScriptSandbox(code, options = {}) {
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const logs = [];
  let settled = false;

  return new Promise((resolve) => {
    const workerUrl = URL.createObjectURL(
      new Blob([buildWorkerSource()], { type: 'text/javascript' }),
    );
    const worker = new Worker(workerUrl);
    const startedAt = performance.now();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
      resolve({
        logs,
        durationMs: Math.round(performance.now() - startedAt),
        ...result,
      });
    };

    const timeout = window.setTimeout(() => {
      finish({
        status: 'timeout',
        error: {
          name: 'TimeoutError',
          message: `Sandbox stopped after ${timeoutMs}ms.`,
          stack: '',
        },
      });
    }, timeoutMs);

    worker.onmessage = (event) => {
      const message = event.data;
      if (message.type === 'log') {
        logs.push(message.log);
        options.onLog?.(message.log);
      }
      if (message.type === 'done') {
        window.clearTimeout(timeout);
        finish(message.result);
      }
    };

    worker.onerror = (event) => {
      window.clearTimeout(timeout);
      finish({
        status: 'failed',
        error: {
          name: 'WorkerError',
          message: event.message,
          stack: `${event.filename || 'worker'}:${event.lineno || 1}:${event.colno || 1}`,
        },
      });
    };

    worker.postMessage({ code });
  });
}

export function explainRuntimeResult(result) {
  if (!result) {
    return [
      'Run a JavaScript file to capture console output, thrown errors, and return values.',
      'The sandbox runs in a Web Worker, so the code cannot access the page DOM.',
    ];
  }

  if (result.status === 'timeout') {
    return [
      'Execution started in an isolated worker.',
      'The code did not finish before the timeout.',
      'This usually means an infinite loop, very heavy computation, or a promise that never settles.',
      'Add a bounded loop condition, reduce the workload, or return/await a finishing promise.',
    ];
  }

  if (result.status === 'passed') {
    const logStep =
      result.logs.length > 0
        ? `The sandbox captured ${result.logs.length} console event${result.logs.length === 1 ? '' : 's'}.`
        : 'The code completed without console output.';
    return [
      'Execution started in an isolated worker.',
      logStep,
      result.returnValue?.value === 'undefined'
        ? 'The script returned undefined, which is normal for many scripts.'
        : `The script returned ${result.returnValue?.value}.`,
      'No thrown runtime error was reported.',
    ];
  }

  const error = result.error ?? {};
  const message = `${error.name || 'Error'}: ${error.message || 'Unknown runtime failure'}`;
  const location = extractUserLocation(error.stack);
  const steps = ['Execution started in an isolated worker.', `The runtime threw ${message}.`];

  if (location) {
    steps.push(`The stack points near line ${location.line}, column ${location.column}.`);
  }

  if (/Cannot read properties|undefined|null/i.test(error.message || '')) {
    steps.push('A value was null or undefined when the code tried to read from it.');
    steps.push('Check the variable before that line and add a guard, default value, or earlier initialization.');
  } else if (/is not defined|ReferenceError/i.test(message)) {
    steps.push('The code referenced a name that is not available in this scope.');
    steps.push('Check spelling, imports, declarations, and whether the value exists before this line runs.');
  } else if (/SyntaxError/i.test(message)) {
    steps.push('The JavaScript engine could not parse the code before execution.');
    steps.push('Fix the nearby token, bracket, string, or unsupported syntax first.');
  } else if (/Maximum call stack|RangeError/i.test(message)) {
    steps.push('The call stack grew too deep, usually from recursion without a solid base case.');
    steps.push('Add or fix the stopping condition, or convert the recursion to an iterative approach.');
  } else {
    steps.push('Read the stack from top to bottom, starting with the first frame inside user code.');
    steps.push('Inspect the values used on that line and add logging or guards around the failing expression.');
  }

  return steps;
}

function extractUserLocation(stack = '') {
  const match = stack.match(/code-doctor-user-code\.js:(\d+):(\d+)/);
  if (!match) return null;
  return {
    line: Math.max(1, Number(match[1]) - 2),
    column: Number(match[2]),
  };
}

function buildWorkerSource() {
  return `
let startedAt = 0;
const logs = [];

function serialize(value, depth = 0) {
  if (depth > 2) return { type: 'object', value: '[Depth limit]' };
  if (value instanceof Error) {
    return {
      type: 'error',
      value: value.name + ': ' + value.message,
      stack: value.stack || ''
    };
  }
  if (typeof value === 'string') return { type: 'string', value };
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) {
    return { type: typeof value, value: String(value) };
  }
  if (typeof value === 'undefined') return { type: 'undefined', value: 'undefined' };
  if (typeof value === 'function') return { type: 'function', value: '[Function ' + (value.name || 'anonymous') + ']' };
  if (Array.isArray(value)) {
    return {
      type: 'array',
      value: '[' + value.slice(0, 12).map((item) => serialize(item, depth + 1).value).join(', ') + (value.length > 12 ? ', ...' : '') + ']'
    };
  }
  try {
    const keys = Object.keys(value).slice(0, 12);
    const preview = keys.map((key) => key + ': ' + serialize(value[key], depth + 1).value).join(', ');
    return { type: 'object', value: '{' + preview + (Object.keys(value).length > 12 ? ', ...' : '') + '}' };
  } catch {
    return { type: 'object', value: String(value) };
  }
}

function serializeError(error) {
  return {
    name: error?.name || 'Error',
    message: error?.message || String(error),
    stack: error?.stack || ''
  };
}

function emitLog(level, args) {
  const log = {
    level,
    args: args.map((item) => serialize(item)),
    elapsedMs: Math.round(performance.now() - startedAt)
  };
  logs.push(log);
  postMessage({ type: 'log', log });
}

const sandboxConsole = {
  log: (...args) => emitLog('log', args),
  info: (...args) => emitLog('info', args),
  warn: (...args) => emitLog('warn', args),
  error: (...args) => emitLog('error', args),
  table: (...args) => emitLog('table', args),
};

function disabled(name) {
  return function blockedApi() {
    throw new Error(name + ' is disabled inside the Code Doctor sandbox.');
  };
}

self.fetch = disabled('fetch');
self.importScripts = disabled('importScripts');
self.XMLHttpRequest = disabled('XMLHttpRequest');
self.WebSocket = disabled('WebSocket');
self.EventSource = disabled('EventSource');
self.Worker = disabled('Worker');
self.window = undefined;
self.document = undefined;
self.localStorage = undefined;
self.sessionStorage = undefined;

self.onmessage = async (event) => {
  startedAt = performance.now();
  const code = String(event.data?.code || '');

  try {
    const runner = new Function(
      'console',
      '"use strict";\\nreturn (async () => {\\n' + code + '\\n})();\\n//# sourceURL=code-doctor-user-code.js'
    );
    const returnValue = await runner(sandboxConsole);
    postMessage({
      type: 'done',
      result: {
        status: 'passed',
        returnValue: serialize(returnValue),
        logs,
        durationMs: Math.round(performance.now() - startedAt)
      }
    });
  } catch (error) {
    postMessage({
      type: 'done',
      result: {
        status: 'failed',
        error: serializeError(error),
        logs,
        durationMs: Math.round(performance.now() - startedAt)
      }
    });
  }
};
`;
}
