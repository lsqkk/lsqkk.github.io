import {auditQuote} from './qai-workspace.mjs';
import {shortHash} from './qai-vfs.mjs';

export function inventory(vfs,{pattern='',limit=40,offset=0,summary=false}={}) {
  const parts=String(pattern).toLowerCase().split('*').filter(Boolean);
  const all=vfs.list().filter(f=>{
    let pos=0;
    for(const part of parts) {
      pos=f.filename.toLowerCase().indexOf(part,pos);
      if(pos<0) return false;
      pos+=part.length;
    }
    return true;
  });
  const counts={};
  for(const f of all) counts[f.source]=(counts[f.source]||0)+1;
  const start=Math.max(0,Math.floor(offset)||0);
  const end=start+Math.min(200,Math.max(1,Math.floor(limit)||40));
  return {count:all.length,counts,next_offset:end<all.length?end:null,
    files:all.slice(start,end).map(f=>summary?[f.file_id,f.filename,f.version]:f)};
}

export function blockReason(text,title='') {
  const body=String(text||'').trim();
  const sample=title+' '+body.slice(0,500);
  if(body.length<1200) {
    if(/captcha|verify you are human|just a moment|安全验证|访问过于频繁/i.test(sample)) return 'anti_bot';
    if(/登录后|请先登录|sign in to (?:continue|view)|log in to (?:continue|view)/i.test(sample)) return 'login_wall';
    if(/订阅后|subscribe to (?:read|continue)/i.test(sample)) return 'paywall';
    if(/enable javascript|需要开启.{0,5}javascript/i.test(sample)) return 'js_required';
  }
  return body?'':'empty';
}

export function grepText(text,query,context=2) {
  const needle=String(query).slice(0,256).toLowerCase();
  const n=Math.min(8,Math.max(0,Math.floor(context)||0));
  const lines=text.split('\n'), hits=[];
  for(let i=0;i<lines.length && hits.length<20;i++) {
    const at=lines[i].toLowerCase().indexOf(needle);
    if(at<0) continue;
    const hit=lines[i].slice(Math.max(0,at-160),at+needle.length+160);
    const before=lines.slice(Math.max(0,i-n),i).join('\n').slice(-180);
    const after=lines.slice(i+1,i+1+n).join('\n').slice(0,180);
    hits.push({line:i+1,text:hit,context:[before,hit,after].filter(Boolean).join('\n')});
  }
  return hits;
}

export function projectJson(text,path,fields) {
  let value=JSON.parse(text);
  for(const key of String(path||'').split('.').filter(Boolean)) {
    if(value==null || !Object.hasOwn(value,key)) throw Error('找不到字段 '+key);
    value=value[key];
  }
  if(fields?.length) {
    const select=row=>Object.fromEntries(fields.filter(k=>row!=null && Object.hasOwn(row,k)).map(k=>[k,row[k]]));
    value=Array.isArray(value)?value.map(select):select(value);
  }
  return JSON.stringify(value,null,2);
}

const numbers=text=>text.match(/[+-]?\d+(?:,\d{3})*(?:\.\d+)?%?/g)||[];
// An exact claim and its number must both occur. This measures bindings, not truth.
export function review(file,quotes) {
  const bindings=quotes.filter(q=>q.found && q.claim?.trim()).map(q=>({...q,values:new Set(numbers(q.quote))}));
  const gaps=[];
  let total=0,covered=0;
  const lines=file.content.split('\n');
  for(let i=0;i<lines.length;i++) {
    const line=lines[i].replace(/https?:\/\/\S+|^\s*\d+[.)]\s+/g,'');
    const values=numbers(line);
    if(!values.length) continue;
    const linked=bindings.filter(q=>line.includes(q.claim));
    for(const value of values) {
      total++;
      if(linked.some(q=>numbers(q.claim).includes(value)&&q.values.has(value))) covered++;
      else if(gaps.length<16) gaps.push({line:i+1,value,context:line.slice(0,120)});
    }
  }
  const claims=new Map();
  for(const q of bindings) {
    if(!claims.has(q.claim)) claims.set(q.claim,new Set());
    claims.get(q.claim).add(q.file_id);
  }
  const groups=new Map();
  for(const q of bindings) {
    const key=q.claim.replace(/\d+(?:\.\d+)?/g,'#');
    if(!numbers(q.claim).length || key.replace(/[^\p{L}]/gu,'').length<2) continue;
    const group=groups.get(key)||new Map();
    group.set(q.file_id,q.claim);
    groups.set(key,group);
  }
  const conflicts=[...groups.values()].filter(g=>new Set(g.values()).size>1).slice(0,8)
    .map(g=>[...g].map(([source,claim])=>({source,claim})));
  return {possible_conflicts:conflicts,total,covered,missing:total-covered,gaps,single_source:[...claims].filter(([,ids])=>ids.size===1).slice(0,10).map(([claim])=>claim)};
}

export function checkpoint(work,label) {
  const {state}=work;
  const item={id:crypto.randomUUID(),label:String(label||'手动保存').slice(0,64),at:Date.now(),
    files:structuredClone(state.files),ledger:structuredClone(state.ledger),recipes:structuredClone(state.recipes)};
  state.snapshots=[item,...(state.snapshots||[])].slice(0,3);
  work.touch();
  return item.id;
}
export function restore(work,id) {
  const item=work.state.snapshots?.find(x=>x.id===id);
  if(!item) throw Error('快照已过期');
  const undo=checkpoint(work,'恢复前 · 自动保存');
  const {files,ledger,recipes}=structuredClone(item);
  Object.assign(work.state,{files,ledger,recipes});
  return undo;
}

export function manifest({state,vfs}) {
  return {schema:'qai/1',created:new Date().toISOString(),steps:state.metrics||[],routes:state.routes||[],
    files:vfs.list().map(f=>({...f,checksum:shortHash(vfs.get(f.file_id).dataUrl||vfs.get(f.file_id).content)})),
    sources:state.ledger.map(q=>q.quote?auditQuote(vfs,q):q),recipes:state.recipes};
}
