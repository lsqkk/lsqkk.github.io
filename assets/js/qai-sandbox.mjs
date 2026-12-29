/**
 * Q-AI 浏览器端隔离代码沙箱 (JS + Python/Pyodide Web Worker)
 * 安全约束：
 * 1. 独立 Blob Web Worker，无 DOM 访问权限，硬超时直接 worker.terminate() 彻底中止死循环
 * 2. network=false（执行用户代码前彻底禁用 fetch / XMLHttpRequest / WebSocket / EventSource / sendBeacon）
 * 3. 临时内存虚拟文件系统，执行结束立即销毁 Worker，仅回传截断后的 stdout/stderr、富表格与新生成的文件产物
 * 4. 优雅降级：环境不支持 Worker 或离线无法加载 Pyodide 时，返回结构化 SANDBOX_UNAVAILABLE 与可执行代码卡片信息
 */

const MAX_STDOUT_CHARS = 12_000;
const MAX_STDERR_CHARS = 6_000;
const MAX_TABLE_ROWS = 50;
const MAX_ARTIFACT_BYTES = 250_000;
const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';

function truncateText(text, limit) {
  const s = String(text || '');
  if (s.length <= limit) return { text: s, truncated: false };
  return {
    text: `${s.slice(0, limit)}\n...[输出过长，已截断，总计 ${s.length} 字符]`,
    truncated: true,
  };
}

function buildJsWorkerSource() {
  return `
    'use strict';
    const __origPostMessage = self.postMessage.bind(self);
    // 严格封锁所有网络与外部导入 API（network = false）
    const __blockedNet = () => { throw new Error('NETWORK_DISABLED: 沙箱处于无网隔离模式，禁止网络请求。'); };
    try {
      self.fetch = __blockedNet;
      self.XMLHttpRequest = function() { __blockedNet(); };
      self.WebSocket = function() { __blockedNet(); };
      self.EventSource = function() { __blockedNet(); };
      self.importScripts = __blockedNet;
      if (self.navigator && 'sendBeacon' in self.navigator) {
        try { Object.defineProperty(self.navigator, 'sendBeacon', { value: __blockedNet }); } catch {}
      }
    } catch {}

    self.onmessage = async (event) => {
      const { code, stdin = '', files = {} } = event.data || {};
      const t0 = performance.now();
      const stdoutChunks = [];
      const stderrChunks = [];
      const tables = [];
      const vfs = Object.assign(Object.create(null), files);
      const writtenFiles = new Set();

      const fmtArg = (v) => {
        if (typeof v === 'string') return v;
        try { return JSON.stringify(v); } catch { return String(v); }
      };

      const sandboxConsole = {
        log: (...args) => stdoutChunks.push(args.map(fmtArg).join(' ')),
        info: (...args) => stdoutChunks.push(args.map(fmtArg).join(' ')),
        warn: (...args) => stderrChunks.push('[warn] ' + args.map(fmtArg).join(' ')),
        error: (...args) => stderrChunks.push('[error] ' + args.map(fmtArg).join(' ')),
        table: (rows) => pushTable(rows, 'console.table'),
      };

      function pushTable(rows, title = '表格结果') {
        if (!Array.isArray(rows) || !rows.length) return;
        const first = rows[0];
        if (first && typeof first === 'object' && !Array.isArray(first)) {
          const cols = [...new Set(rows.slice(0, 50).flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))].slice(0, 24);
          const dataRows = rows.slice(0, ${MAX_TABLE_ROWS}).map((r) => cols.map((c) => r?.[c] ?? ''));
          tables.push({ title, columns: cols, rows: dataRows, total_rows: rows.length, truncated: rows.length > ${MAX_TABLE_ROWS} });
        } else if (Array.isArray(first)) {
          const cols = first.map((_, idx) => 'col_' + (idx + 1));
          const dataRows = rows.slice(0, ${MAX_TABLE_ROWS}).map((r) => Array.isArray(r) ? r.slice(0, 24) : [r]);
          tables.push({ title, columns: cols, rows: dataRows, total_rows: rows.length, truncated: rows.length > ${MAX_TABLE_ROWS} });
        }
      }

      const fs = {
        list: () => Object.keys(vfs),
        exists: (name) => Object.prototype.hasOwnProperty.call(vfs, String(name)),
        readFile: (name) => {
          const key = String(name);
          if (!Object.prototype.hasOwnProperty.call(vfs, key)) {
            throw new Error('ENOENT: 工作区中不存在文件 ' + key);
          }
          return vfs[key];
        },
        writeFile: (name, content) => {
          const key = String(name).replace(/^\\/+/, '').slice(0, 120);
          if (!key) throw new Error('文件名无效');
          const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
          if (text.length > ${MAX_ARTIFACT_BYTES}) {
            throw new Error('写入文件超过单文件大小上限 (${MAX_ARTIFACT_BYTES} 字符)');
          }
          vfs[key] = text;
          writtenFiles.add(key);
          return { filename: key, chars: text.length };
        },
      };

      const stdinLines = String(stdin || '').split(/\\r?\\n/);
      let stdinIdx = 0;
      const readStdin = () => String(stdin || '');
      const readLine = () => (stdinIdx < stdinLines.length ? stdinLines[stdinIdx++] : '');

      let exitCode = 0;
      let returnValue = undefined;
      try {
        const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
        const fn = new AsyncFunction('console', 'fs', 'stdin', 'readStdin', 'readLine', 'outputTable', code);
        returnValue = await fn(sandboxConsole, fs, String(stdin || ''), readStdin, readLine, pushTable);
        if (Array.isArray(returnValue) && returnValue.length && typeof returnValue[0] === 'object' && !tables.length) {
          pushTable(returnValue, '返回值表格');
        } else if (returnValue !== undefined && !stdoutChunks.length) {
          stdoutChunks.push(fmtArg(returnValue));
        }
      } catch (err) {
        exitCode = 1;
        stderrChunks.push(err?.message || String(err));
      }

      const artifacts = [];
      for (const name of writtenFiles) {
        artifacts.push({ filename: name, content: vfs[name] });
      }

      __origPostMessage({
        exit_code: exitCode,
        stdout: stdoutChunks.join('\\n'),
        stderr: stderrChunks.join('\\n'),
        tables,
        artifacts,
        duration_ms: Math.round(performance.now() - t0),
      });
    };
  `;
}

function buildPythonWorkerSource() {
  return `
    'use strict';
    const __origPostMessage = self.postMessage.bind(self);
    const __blockedNet = () => { throw new Error('NETWORK_DISABLED: Python 沙箱已封锁网络访问。'); };

    self.onmessage = async (event) => {
      const { code, stdin = '', files = {}, packages = [] } = event.data || {};
      const t0 = performance.now();
      try {
        importScripts('${PYODIDE_CDN}pyodide.js');
        const pyodide = await loadPyodide({ indexURL: '${PYODIDE_CDN}' });

        // 仅允许预加载用户声明或代码 import 到的内置 Pyodide 科学计算包（执行用户代码前完成，之后彻底断网）
        const wanted = new Set(Array.isArray(packages) ? packages.filter((p) => /^[a-zA-Z0-9_-]{1,32}$/.test(p)) : []);
        const autoPkgs = ['numpy', 'pandas', 'scipy', 'matplotlib', 'sympy'];
        for (const pkg of autoPkgs) {
          if (new RegExp('\\\\b(?:import|from)\\\\s+' + pkg + '\\\\b').test(code)) wanted.add(pkg);
        }
        if (wanted.size) {
          await pyodide.loadPackage([...wanted]);
        }
        // 通知宿主 Pyodide 环境已就绪，开始正式代码执行计时
        __origPostMessage({ phase: 'exec_start' });

        // 加载完成后立即封锁 JS 网络 API（实现代码执行期无网隔离）
        try {
          self.fetch = __blockedNet;
          self.XMLHttpRequest = function() { __blockedNet(); };
          self.WebSocket = function() { __blockedNet(); };
          self.EventSource = function() { __blockedNet(); };
          self.importScripts = __blockedNet;
        } catch {}

        // 挂载输入文件到 /work
        try { pyodide.FS.mkdir('/work'); } catch {}
        const initialMeta = new Map();
        for (const [name, content] of Object.entries(files || {})) {
          const safeName = String(name).replace(/^\\/+/, '').replace(/\\//g, '_');
          const full = '/work/' + safeName;
          pyodide.FS.writeFile(full, String(content ?? ''), { encoding: 'utf8' });
          initialMeta.set(safeName, String(content ?? ''));
        }

        pyodide.globals.set('__QAI_USER_CODE__', String(code || ''));
        pyodide.globals.set('__QAI_STDIN__', String(stdin || ''));

        const wrapper = \`
import io, os, sys, json, traceback
os.chdir('/work')
_stdout = io.StringIO()
_stderr = io.StringIO()
_orig_out, _orig_err, _orig_in = sys.stdout, sys.stderr, sys.stdin
sys.stdout, sys.stderr, sys.stdin = _stdout, _stderr, io.StringIO(__QAI_STDIN__)
_ns = {'__name__': '__main__'}
_exit_code = 0
_tables = []

def _df_to_table(df, title='DataFrame'):
    try:
        cols = [str(c) for c in list(df.columns)][:24]
        total = int(len(df))
        head = df.head(${MAX_TABLE_ROWS})
        rows = []
        for _, r in head.iterrows():
            rows.append([None if (v != v) else (v.item() if hasattr(v, 'item') else str(v) if not isinstance(v, (int, float, bool, str, type(None))) else v) for v in list(r)[:24]])
        _tables.append({'title': title, 'columns': cols, 'rows': rows, 'total_rows': total, 'truncated': total > ${MAX_TABLE_ROWS}})
    except Exception:
        pass

try:
    exec(compile(__QAI_USER_CODE__, '<sandbox>', 'exec'), _ns)
    # 自动捕获 pandas DataFrame 变量（result_df / df 或任意 DataFrame）
    for _k in ('result_df', 'output_df', 'df'):
        _v = _ns.get(_k)
        if _v is not None and hasattr(_v, 'columns') and hasattr(_v, 'iterrows'):
            _df_to_table(_v, _k)
            break
    if not _tables:
        for _k, _v in _ns.items():
            if not _k.startswith('_') and hasattr(_v, 'columns') and hasattr(_v, 'iterrows'):
                _df_to_table(_v, _k)
                break
    # 自动捕获 matplotlib 未保存图形为 PNG
    try:
        if 'matplotlib.pyplot' in sys.modules:
            _plt = sys.modules['matplotlib.pyplot']
            _fignums = _plt.get_fignums()
            for _idx, _num in enumerate(_fignums[:3]):
                _fig = _plt.figure(_num)
                _out_path = f'/work/chart_{_idx + 1}.png'
                _fig.savefig(_out_path, format='png', dpi=144, bbox_inches='tight')
            _plt.close('all')
    except Exception:
        pass
except Exception:
    _exit_code = 1
    _stderr.write(traceback.format_exc())
finally:
    sys.stdout, sys.stderr, sys.stdin = _orig_out, _orig_err, _orig_in

json.dumps({
    'exit_code': _exit_code,
    'stdout': _stdout.getvalue(),
    'stderr': _stderr.getvalue(),
    'tables': _tables,
})
\`;
        const rawJson = await pyodide.runPythonAsync(wrapper);
        const parsed = JSON.parse(rawJson);

        // 收集 /work 下新生成或修改的文本产物及图片产物 (PNG/JPG/SVG/WEBP)
        const artifacts = [];
        const images = [];
        try {
          const entries = pyodide.FS.readdir('/work').filter((n) => n !== '.' && n !== '..');
          for (const name of entries) {
            const full = '/work/' + name;
            const stat = pyodide.FS.stat(full);
            if (!pyodide.FS.isFile(stat.mode)) continue;
            if (/\\.(png|jpg|jpeg|webp)$/i.test(name)) {
              if (stat.size <= 2 * 1024 * 1024) {
                const rawBytes = pyodide.FS.readFile(full);
                let bin = '';
                for (let i = 0; i < rawBytes.length; i++) bin += String.fromCharCode(rawBytes[i]);
                const ext = name.split('.').pop().toLowerCase();
                const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
                images.push({ filename: name, mime, data_url: 'data:' + mime + ';base64,' + btoa(bin) });
              }
              continue;
            }
            if (stat.size > ${MAX_ARTIFACT_BYTES}) continue;
            const content = pyodide.FS.readFile(full, { encoding: 'utf8' });
            if (!initialMeta.has(name) || initialMeta.get(name) !== content) {
              artifacts.push({ filename: name, content });
              if (/\\.svg$/i.test(name)) {
                images.push({ filename: name, mime: 'image/svg+xml', data_url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(content) });
              }
            }
          }
        } catch {}

        __origPostMessage({
          exit_code: parsed.exit_code,
          stdout: parsed.stdout,
          stderr: parsed.stderr,
          tables: parsed.tables || [],
          artifacts,
          images,
          duration_ms: Math.round(performance.now() - t0),
        });
      } catch (err) {
        __origPostMessage({
          unavailable: true,
          error: err?.message || String(err),
          duration_ms: Math.round(performance.now() - t0),
        });
      }
    };
  `;
}

/**
 * 在浏览器 Web Worker 中执行代码
 */
export async function executeInBrowserSandbox({
  language = 'js',
  code = '',
  stdin = '',
  files = {},
  timeoutMs = 10000,
  packages = [],
  signal,
} = {}) {
  const lang = String(language || 'js').toLowerCase();
  if (!['js', 'javascript', 'python', 'py'].includes(lang)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_ARGS',
        message: `不支持的沙箱语言：${language}`,
        suggestion: '请使用 language: "js" 或 language: "python"。',
      },
    };
  }
  const isPython = lang === 'python' || lang === 'py';
  const clampedTimeout = Math.max(1000, Math.min(45000, Number(timeoutMs) || (isPython ? 30000 : 15000)));
  // Pyodide 首次加载运行环境与用户代码执行分离计时：加载阶段给足 60s，代码执行严格按 clampedTimeout 计时
  const bootTimeout = isPython ? 60000 : clampedTimeout;

  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return {
      ok: false,
      error: {
        code: 'SANDBOX_UNAVAILABLE',
        message: '当前运行环境不支持 Web Worker 沙箱。',
        suggestion: '已返回可执行代码，请交给用户本地运行，或改用 calculate_math 完成基础计算。',
      },
      fallback: { mode: 'local_code_card', language: isPython ? 'python' : 'js', code },
      meta: { degraded: true },
    };
  }

  const workerCode = isPython ? buildPythonWorkerSource() : buildJsWorkerSource();
  const blob = new Blob([workerCode], { type: 'application/javascript' });
  const workerUrl = URL.createObjectURL(blob);
  const worker = new Worker(workerUrl);

  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try { worker.terminate(); } catch {}
      try { URL.revokeObjectURL(workerUrl); } catch {}
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(payload);
    };

    const onAbort = () => {
      finish({
        ok: false,
        error: {
          code: 'ABORTED',
          message: '代码执行已被用户中止。',
          suggestion: '等待用户下一步指示。',
        },
      });
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    let timer = setTimeout(() => {
      finish({
        ok: false,
        error: {
          code: 'TIMEOUT',
          message: `沙箱${isPython ? '加载或' : ''}执行超时，已强制销毁 Worker。`,
          suggestion: isPython
            ? '若是首次加载 Pyodide 科学包较慢导致超时，请重试（浏览器已缓存）或改用 language: "js" 执行轻量计算。'
            : '请检查是否存在死循环或全量大数据计算；建议先抽样小批量数据，或将 timeout_ms 调高至最多 45000。',
        },
        meta: { duration_ms: bootTimeout, cost_hint: 'high' },
      });
    }, bootTimeout);

    worker.onerror = (err) => {
      finish({
        ok: false,
        error: {
          code: 'SANDBOX_UNAVAILABLE',
          message: `沙箱 Worker 启动失败：${err.message || '未知错误'}`,
          suggestion: isPython
            ? '浏览器可能离线或无法访问 Pyodide CDN，建议改用 language: "js" 重试，或返回代码给用户本地运行。'
            : '请检查代码语法，或返回代码给用户本地运行。',
        },
        fallback: { mode: 'local_code_card', language: isPython ? 'python' : 'js', code },
        meta: { degraded: true },
      });
    };

    worker.onmessage = (event) => {
      const data = event.data || {};
      if (data.phase === 'exec_start') {
        clearTimeout(timer);
        timer = setTimeout(() => {
          finish({
            ok: false,
            error: {
              code: 'TIMEOUT',
              message: `Python 代码执行超过 ${clampedTimeout}ms 上限，已强制销毁 Worker。`,
              suggestion: '请优化算法或先抽样小批量数据，或调高 timeout_ms（上限 45000）。',
            },
            meta: { duration_ms: clampedTimeout, cost_hint: 'high' },
          });
        }, clampedTimeout);
        return;
      }
      if (data.unavailable) {
        finish({
          ok: false,
          error: {
            code: 'SANDBOX_UNAVAILABLE',
            message: `Python (Pyodide) 沙箱当前不可用：${data.error || '无法加载运行环境'}`,
            suggestion: '已触发降级策略：建议改用 language: "js" 执行，或直接将代码呈现给用户在本地运行。',
          },
          fallback: { mode: 'local_code_card', language: 'python', code },
          meta: { duration_ms: data.duration_ms || 0, degraded: true },
        });
        return;
      }

      const out = truncateText(data.stdout, MAX_STDOUT_CHARS);
      const err = truncateText(data.stderr, MAX_STDERR_CHARS);
      const ok = data.exit_code === 0;
      finish({
        ok,
        data: {
          language: isPython ? 'python' : 'js',
          exit_code: data.exit_code,
          stdout: out.text,
          stderr: err.text,
          truncated: out.truncated || err.truncated,
          tables: Array.isArray(data.tables) ? data.tables : [],
          raw_artifacts: Array.isArray(data.artifacts) ? data.artifacts : [],
          images: Array.isArray(data.images) ? data.images : [],
          duration_ms: data.duration_ms || 0,
        },
        ...(ok ? {} : {
          error: {
            code: 'RUNTIME_ERROR',
            message: err.text.slice(0, 300) || '代码运行报错（非零退出码）',
            suggestion: '请根据 stderr 中的报错信息修正代码后重新调用 run_code。',
          },
        }),
        meta: {
          duration_ms: data.duration_ms || 0,
          estimated_tokens: Math.ceil((out.text.length + err.text.length) / 3),
          cost_hint: (data.duration_ms || 0) > 5000 ? 'medium' : 'low',
        },
      });
    };

    worker.postMessage({ code: String(code || ''), stdin: String(stdin || ''), files, packages });
  });
}
