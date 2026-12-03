import assert from 'node:assert/strict';

export const boundedRunner = 'dist/shared/utils/bounded-command-runner.js';
export const ownedRunner = 'dist/shared/utils/native-command-gate-runner.mjs';

// Derive only the command-gate copy from the authenticated shared runner.
// Other upstream users keep the original runner and its behavior.
export function commandGateRunnerSource(source, {quota = false} = {}) {
  function edit(before, after) {
    assert.equal(source.split(before).length, 2, `Unique bounded runner anchor: ${before}`);
    source = source.replace(before, after);
  }
  source = "import {fileURLToPath} from 'node:url';\nimport {registerProjectExecutionGate,waitForProjectExecutionGate} from '../../infra/task/native-gate-groups.mjs';\n" + source;
  if (quota) source = "import {quotaGateCommand,quotaGateFinished,quotaGateOutputStream} from '../../features/web-ui/occurrence-quota.mjs';\n" + source;
  edit(`        const child = spawn(options.command, {
            cwd: options.cwd,
            shell: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: options.env,
        });`, `        const owned = process.platform !== 'win32';
        let child, timeout, gateStdout, gateStderr;
        const quotaLifecycle = {};
        let ownedExitCode;
        let registered = false;`);
  const startup = `        const command = ${quota ? 'quotaGateCommand(options.command, quotaLifecycle)' : 'options.command'};
        child = spawn(owned ? process.execPath : command,
            owned ? [fileURLToPath(new URL('../../core/workflow/quality-gates/native-gate-supervisor.mjs', import.meta.url)), command] : [], {
            cwd: options.cwd, shell: !owned, detached: owned,
            stdio: owned ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'], env: options.env,
        });
        child.on('message', message => {
            if (message?.type === 'gate-exit' && Number.isInteger(message.code)) ownedExitCode = message.code;
            if (!owned || registered || terminating || finalizing || message?.type !== 'gate-ready') return;
            try {
                registerProjectExecutionGate(child.pid);
                registered = true;
                child.send({type:'start'}, error => { if (error) fail(error); });
            } catch (error) { fail(error); }
        });
        child.stdin?.on('error', fail);`;
  edit('        let settled = false;', '        let settled = false;\n        let finalizing;');
  const outputSetup = `        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        child.stdout?.on('data', onStdout);
        child.stderr?.on('data', onStderr);`;
  edit(outputSetup, '');
  // Capture raw bytes before the upstream UTF-8 bounded display conversion.
  const captureSetup = `        gateStdout = ${quota ? "quotaGateOutputStream(child.stdout, 'stdout', fail, quotaLifecycle)" : 'child.stdout'};
        gateStderr = ${quota ? "quotaGateOutputStream(child.stderr, 'stderr', fail, quotaLifecycle)" : 'child.stderr'};
${outputSetup.replaceAll('child.stdout?', 'gateStdout?').replaceAll('child.stderr?', 'gateStderr?')}`;
  edit('        function settle() {\n            if (settled)\n                return;\n            settled = true;', `        function settle() {
            if (!finalizing) finalizing = Promise.resolve().then(finalize);
            return finalizing;
        }
        async function finalize() {
            // Preparation, spawn, close, error and deadline share one barrier.
            clearTimeout(timeout);
            clearTimeout(forceKillTimer);
            clearTimeout(settleTimer);
            try { if (owned) child?.stdin?.end(); } catch (error) { recordError(error); }
            try { if (owned && child?.pid !== undefined) await waitForProjectExecutionGate(child.pid); }
            catch (error) { recordError(error); }
            if (owned) result.exitCode = ownedExitCode ?? 1;
            if (terminating || result.error || result.timedOut || result.aborted) result.exitCode = 1;
            ${quota ? 'try { await quotaGateFinished({exitCode:result.exitCode,timedOut:result.timedOut}, quotaLifecycle); }\n            catch (error) { recordError(error); result.exitCode = 1; }' : ''}
            settled = true;`);
  edit(`            options.signal?.removeEventListener('abort', onAbort);
            child.stdout?.removeListener('data', onStdout);
            child.stderr?.removeListener('data', onStderr);
            child.stdout?.destroy();
            child.stderr?.destroy();`, `            try { options.signal?.removeEventListener('abort', onAbort); } catch (error) { recordError(error); }
            for (const stream of new Set([gateStdout, gateStderr, child?.stdout, child?.stderr])) {
                try { stream?.destroy(); } catch (error) { recordError(error); }
            }
            if (result.error) result.exitCode = 1;`);
  edit('        function terminate() {', `        function recordError(error) {
            result.error ??= error;
            result.stderr += '\\n' + (error instanceof Error ? error.message : String(error));
        }
        function fail(error) {
            if (settled) return;
            recordError(error);
            terminate();
        }
        function terminate() {`);
  edit('            terminating = true;\n            clearTimeout(timeout);', `            terminating = true;
            clearTimeout(timeout);
            try { if (owned) child?.stdin?.end(); } catch (error) { recordError(error); }
            if (!child) { settle(); return; }
            settleTimer = setTimeout(settle, 1100);`);
  edit('                settleTimer = setTimeout(settle, 1000);', '                // The bounded fallback was armed before the first kill.');
  edit('            if (settled || terminating)', '            if (settled || finalizing || terminating)');
  edit('            result.error = new Error(`Failed to kill command: ${message}`);\n            result.stderr += `${result.stderr ? \'\\n\' : \'\'}${result.error.message}`;',
    '            recordError(new Error(`Failed to kill command: ${message}`));');
  edit(`            result.error = error;
            result.stderr ||= error.message;
            settle();`, '            fail(error);');
  edit("        child.once('close', (code) => {\n            if (settled)", "        child.once('close', (code) => {\n            if (settled || finalizing)");
  // All state and handlers exist before any synchronous acquisition. Install
  // child error/close handlers before capture/encoding can fail after spawn.
  edit('        const timeout = setTimeout(() => {', '        try {\n'+startup+'\n        timeout = setTimeout(() => {');
  edit("        options.signal?.addEventListener('abort', onAbort, { once: true });", captureSetup+"\n        options.signal?.addEventListener('abort', onAbort, { once: true });");
  edit('        if (options.signal?.aborted)\n            onAbort();', '        if (options.signal?.aborted)\n            onAbort();\n        } catch (error) { fail(error); }');
  return source;
}
