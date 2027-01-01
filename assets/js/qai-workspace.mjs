import { createWorkspaceVfs, shortHash, parseCsvRow, inferFormat } from './qai-vfs.mjs';

let database;
function openDb() {
  return database ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('qai-local-work', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('sessions');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// A tool succeeds only after the transaction commits. Reject stale writes across tabs.
async function transact(id, next) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions', next ? 'readwrite' : 'readonly');
    const store = tx.objectStore('sessions');
    const req = store.get(id);
    tx.onabort = () => reject(tx.error || new Error('工作区版本已变化，请刷新后继续。'));
    tx.oncomplete = () => resolve(req.result);
    req.onsuccess = () => {
      if (!next) return;
      if ((req.result?.revision || 0) !== next.revision) return tx.abort();
      store.put({ ...next, revision: next.revision + 1 }, id);
    };
  });
}

export async function openWorkspace(id, messages = []) {
  const stored = await transact(id);
  const state = stored || { revision: 0, files: {}, ledger: [], recipes: [] };
  let dirty = !stored;
  const vfs = createWorkspaceVfs({ workspaceId: id, storage: {
    loadBucket: () => state.files,
    saveBucket(files) { state.files = files; dirty = true; },
  } });
  if (!stored) {
    // Never copy the shared draft bucket. Recover only cards attached to this chat.
    const legacy = createWorkspaceVfs({ workspaceId: id });
    for (const summary of legacy.list()) state.files[summary.file_id] = legacy.get(summary.file_id);
    for (const msg of messages) for (const a of msg.deliverables || []) {
      if (!a.filename || a.ref || (a.content == null && !a.dataUrl)) continue;
      const old = vfs.get(a.file_id || a.filename);
      if (old && old.version >= (a.version || 1)) continue;
      const { file } = vfs.upsert({ ...a, fileIdOverride: a.file_id || a.id });
      file.version = Math.max(file.version, Number(a.version) || 1);
    }
  }
  return {
    vfs, state,
    touch() { dirty = true; },
    record(key, item) {
      state[key].unshift(item);
      if (key==='recipes') state[key].splice(6);
      else if (state[key].length>160) {
        const i=state[key].findLastIndex(x=>!x.quote);
        if (i>=0) state[key].splice(i,1);
      }
      dirty = true;
    },
    async commit() {
      if (!dirty) return;
      await transact(id, state);
      state.revision++;
      dirty = false;
    },
    async fork(target) { await transact(target, { ...state, revision: 0 }); },
  };
}

export function documentText(filename, content, policy, format) {
  const text = String(content ?? '');
  const prose = ['md','csv','txt','word'].includes(inferFormat(filename, format));
  if (policy === 'literal' || !prose || /[\r\n]/.test(text)) return text;
  const breaks = text.match(/\\(?:r\\)?n/g) || [];
  if (policy !== 'decode' && (breaks.length < 2 || /\x60|[a-z]:\\|\\\\/i.test(text))) return text;
  return text.replace(/\\(?:r\\)?n/g, '\n');
}

export function repairCsv(file) {
  const rows = file.content.split(/(\r?\n)/);
  let width;
  const fixed = [];
  for (let i = 0; i < rows.length; i += 2) {
    if (!rows[i].trim()) continue;
    const parsed = parseCsvRow(rows[i]);
    if (parsed.unclosedQuotes) return null;
    width ??= parsed.cells.length;
    if (parsed.cells.length < width) {
      rows[i] += ','.repeat(width - parsed.cells.length);
      fixed.push(i / 2 + 1);
    }
  }
  return fixed.length ? { content: rows.join(''), fixed } : null;
}

export function searchFiles(vfs, query, fileId) {
  const needle = String(query || '').toLowerCase();
  const matches = [];
  if (!needle) return matches;
  for (const file of fileId ? [vfs.get(fileId)] : vfs.list().map(f => vfs.get(f.file_id))) {
    if (!file?.content) continue;
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const at = lines[i].toLowerCase().indexOf(needle);
      if (at < 0) continue;
      matches.push({ file_id:file.id, filename:file.filename, version:file.version, line:i+1,
        text:lines[i].slice(Math.max(0, at-80), at+200) });
      if (matches.length >= 30) return matches;
    }
  }
  return matches;
}

export function normalizedHit(hit, preferred = []) {
  try {
    const u = new URL(hit.url);
    if (!['https:', 'http:'].includes(u.protocol)) return null;
    if (/^#\d+$/.test(u.hash)) u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k);
    const priority = preferred.some(d => u.hostname === d || u.hostname.endsWith('.' + d));
    return { ...hit, url:u.href, date:hit.date || 'unknown', domain:u.hostname, preferred:priority };
  } catch { return null; }
}

export function chunks(text) {
  const out = [];
  for (let start = 0, line = 1; start < text.length; start += 8000) {
    const part = text.slice(start,start+8000);
    const end = line + part.split('\n').length - 1;
    out.push({ start, end:start+part.length, lines:[line,end], hash:shortHash(part) });
    line = end;
  }
  return out;
}

export function auditQuote(vfs, item) {
  const f = vfs.get(item.file_id);
  const text=f?.content || '';
  let at=item.quote ? text.indexOf(item.quote) : -1;
  // A,10 is not evidence for A,100 or A,10.5.
  while (at>=0) {
    const end=at+item.quote.length;
    const left=/^\d/.test(item.quote) && /(?:\d|\d\.)$/.test(text.slice(Math.max(0,at-2),at));
    const right=/\d$/.test(item.quote) && /^(?:\d|\.\d)/.test(text.slice(end,end+2));
    if (!left && !right) break;
    at=text.indexOf(item.quote,at+1);
  }
  const original_line=item.original_line || item.line || null;
  const changed=at<0 ? f?.content?.split(/\r?\n/)[original_line-1]?.slice(0,300) : undefined;
  const report=at<0 ? vfs.get(item.report) : null;
  const needles=[item.claim,item.quote,...(item.quote.match(/-?\d+(?:\.\d+)?/g)||[])].filter(Boolean);
  const candidates=[];
  if (report) {
    for (const [i,line] of report.content.split(/\r?\n/).entries()) {
      if (needles.some(s=>line.includes(s))) candidates.push({line:i+1,text:line.slice(0,220)});
      if (candidates.length>=8) break;
    }
  }
  return { ...item, original_line, current_text_at_old_line:changed, report_candidates:candidates, found:at >= 0, current_version:f?.version, line:at < 0 ? null : f.content.slice(0,at).split('\n').length };
}

export async function discardWorkspace(id) {
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('sessions','readwrite');
    tx.objectStore('sessions').delete(id);
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
  });
}

// Export the file versions attached to messages, excluding unrelated data, prompts and executable recipes.
export async function hydrateCards(chat) {
  if (!chat.workspaceId || !chat.messages.some(m=>m.deliverables?.some(a=>a.ref))) return chat;
  const {vfs}=await openWorkspace(chat.workspaceId,chat.messages);
  const copy=structuredClone(chat);
  for (const message of copy.messages) for (const card of message.deliverables || []) {
    if (!card.ref) continue;
    const file=vfs.get(card.file_id || card.id);
    const snapshot=file?.version===card.version ? file : file?.versions.find(v=>v.version===card.version);
    if (snapshot) {
      delete card.ref;
      card.content=snapshot.content;
      card.dataUrl=snapshot.dataUrl;
    } else card.unavailable=true;
  }
  return copy;
}

function stamp(f) {
  return f && JSON.stringify([f.version,f.filename,f.updatedAt,f.sha256_short]);
}
export function rememberWrites(state,before) {
  const writes=[];
  for(const [id,file] of Object.entries(state.files)){
    if(stamp(file)!==stamp(before[id]))writes.push({id,name:file.filename,expected:stamp(file),prior:before[id]});
  }
  if(writes.length)state.lastWrites=writes;
}
export async function undoWrites(work) {
  const {state}=work;
  const writes=state.lastWrites;
  if(!writes?.length||writes.some(w=>stamp(state.files[w.id])!==w.expected))
    throw Error('文件已发生变化，未撤销。请查看各文件版本。');
  const original=state.files;
  state.files={...original};
  for(const {id,prior} of writes){
    if(prior)state.files[id]=prior;
    else delete state.files[id];
  }
  delete state.lastWrites;
  work.touch();
  try{await work.commit()}catch(e){state.files=original;state.lastWrites=writes;throw e}
}
