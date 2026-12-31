import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOBODY_UID = 65534;
const NOBODY_GID = 65534;
const MAX_OUTPUT_BYTES = 64 * 1024;

const LOCAL_LANGS = {
    '105': { kind: 'cpp', file: 'main.cpp', compiler: '/usr/bin/g++', args: ['-O2', '-std=c++20', '-DONLINE_JUDGE', '-fmax-errors=5'] },
    '54':  { kind: 'cpp', file: 'main.cpp', compiler: '/usr/bin/g++', args: ['-O2', '-std=c++17', '-DONLINE_JUDGE', '-fmax-errors=5'] },
    '103': { kind: 'c',   file: 'main.c',   compiler: '/usr/bin/gcc', args: ['-O2', '-std=c17', '-DONLINE_JUDGE', '-fmax-errors=5'] },
    '109': { kind: 'py',  file: 'main.py',  runtime: '/usr/bin/python3', args: ['-I', '-B'] },
    '71':  { kind: 'py',  file: 'main.py',  runtime: '/usr/bin/python3', args: ['-I', '-B'] },
    '102': { kind: 'js',  file: 'main.js',  runtime: '/usr/bin/node', args: ['--disallow-code-generation-from-strings'] },
};

let activeJobs = 0;
const waitQueue = [];

async function acquireSlot() {
    if (activeJobs < 2) {
        activeJobs++;
        return;
    }
    await new Promise(resolve => waitQueue.push(resolve));
    activeJobs++;
}

function releaseSlot() {
    activeJobs = Math.max(0, activeJobs - 1);
    const next = waitQueue.shift();
    if (next) next();
}

export function canRunLocally(languageId) {
    if (process.platform !== 'linux' || process.env.OJ_LOCAL_JUDGE === '0') return false;
    const spec = LOCAL_LANGS[String(languageId)];
    if (!spec) return false;
    return existsSync(spec.compiler || spec.runtime);
}

function normalizeOutput(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
}

function spawnBounded(command, args, { cwd, stdin = '', timeoutMs = 4000, dropPrivs = false } = {}) {
    return new Promise(resolve => {
        const start = performance.now();
        const opts = {
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { PATH: '/usr/bin:/bin', HOME: cwd, LANG: 'C.UTF-8' },
        };
        if (dropPrivs && typeof process.getuid === 'function' && process.getuid() === 0) {
            opts.uid = NOBODY_UID;
            opts.gid = NOBODY_GID;
        }
        let child;
        try {
            child = spawn(command, args, opts);
        } catch (err) {
            return resolve({ code: -1, signal: null, stdout: '', stderr: err.message, timedOut: false, elapsedSec: 0 });
        }

        const outChunks = [];
        const errChunks = [];
        let outBytes = 0;
        let errBytes = 0;
        let timedOut = false;
        let finished = false;

        const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGKILL'); } catch {}
        }, timeoutMs);

        child.stdout.on('data', chunk => {
            outBytes += chunk.length;
            if (outBytes <= MAX_OUTPUT_BYTES) outChunks.push(chunk);
            else {
                try { child.kill('SIGKILL'); } catch {}
            }
        });
        child.stderr.on('data', chunk => {
            errBytes += chunk.length;
            if (errBytes <= MAX_OUTPUT_BYTES) errChunks.push(chunk);
        });
        child.on('error', err => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve({
                code: -1,
                signal: null,
                stdout: Buffer.concat(outChunks).toString('utf8'),
                stderr: err.message,
                timedOut,
                elapsedSec: Number(((performance.now() - start) / 1000).toFixed(3)),
            });
        });
        child.on('close', (code, signal) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve({
                code,
                signal,
                stdout: Buffer.concat(outChunks).toString('utf8'),
                stderr: Buffer.concat(errChunks).toString('utf8'),
                timedOut,
                elapsedSec: Number(((performance.now() - start) / 1000).toFixed(3)),
            });
        });

        try {
            if (stdin) child.stdin.write(stdin);
            child.stdin.end();
        } catch {}
    });
}

export async function runLocalBatch(tests, { code, languageId, cpu }) {
    const spec = LOCAL_LANGS[String(languageId)];
    if (!spec) return null;

    await acquireSlot();
    const workdir = mkdtempSync(join(tmpdir(), 'quark-oj-'));
    try {
        chmodSync(workdir, 0o755);
        const srcPath = join(workdir, spec.file);
        writeFileSync(srcPath, code, 'utf8');
        chmodSync(srcPath, 0o644);

        let runCmd;
        let runArgs;
        if (spec.compiler) {
            const binPath = join(workdir, 'main');
            const compile = await spawnBounded(spec.compiler, [...spec.args, srcPath, '-o', binPath], {
                cwd: workdir,
                timeoutMs: 10_000,
                dropPrivs: false,
            });
            if (compile.timedOut || compile.code !== 0) {
                return [{
                    status: 'CE',
                    time: compile.elapsedSec,
                    memory: null,
                    stdout: '',
                    diagnostic: (compile.timedOut ? '编译超时。\n' : '') + (compile.stderr || compile.stdout || '编译失败。').slice(0, 4000),
                }];
            }
            chmodSync(binPath, 0o755);
            runCmd = binPath;
            runArgs = [];
        } else {
            runCmd = spec.runtime;
            runArgs = [...spec.args, srcPath];
        }

        const cpuLimit = Math.max(1, Math.ceil((spec.kind === 'py' || spec.kind === 'js') ? cpu + 1.5 : cpu));
        const wallTimeoutMs = Math.min(12_000, Math.round((cpuLimit + 1.5) * 1000));
        const results = [];

        for (const test of tests) {
            const run = await spawnBounded('/bin/sh', [
                '-c',
                `ulimit -t ${cpuLimit} -f 1024; exec "$@"`,
                '--',
                runCmd,
                ...runArgs,
            ], {
                cwd: workdir,
                stdin: test.input ?? '',
                timeoutMs: wallTimeoutMs,
                dropPrivs: true,
            });

            let status;
            if (run.timedOut || run.signal === 'SIGXCPU' || run.signal === 'SIGKILL') {
                status = 'TLE';
            } else if (run.code !== 0) {
                status = 'RTE';
            } else if (test.expected === undefined) {
                status = 'OK';
            } else {
                status = normalizeOutput(run.stdout) === normalizeOutput(test.expected) ? 'AC' : 'WA';
            }

            results.push({
                status,
                time: run.elapsedSec,
                memory: null,
                stdout: run.stdout.slice(0, 4000),
                diagnostic: run.stderr.slice(0, 4000),
            });
        }
        return results;
    } finally {
        try { rmSync(workdir, { recursive: true, force: true }); } catch {}
        releaseSlot();
    }
}
