import {auditQuote,searchFiles} from './qai-workspace.mjs';
import {executeInBrowserSandbox} from './qai-sandbox.mjs';
import {sandboxSummary} from './qai-tools.mjs';

function node(parent,tag,text,style) {
  const n=document.createElement(tag);
  if (text!=null) n.textContent=text;
  if (style) n.className=style;
  parent.append(n);
  return n;
}
function action(parent,label,fn) {
  const b=node(parent,'button',label,'qai-file-fmt-btn');
  b.onclick=async()=>{
    b.disabled=true;
    try { await fn(); } catch(e) { node(parent,'p',e.message,'field-error'); }
    finally { b.disabled=false; }
  };
  return b;
}
function download(name,content,url) {
  const link=document.createElement('a');
  link.download=name;
  link.href=url || URL.createObjectURL(new Blob([content]));
  link.click();
  if (!url) setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function diff(parent,before,after) {
  const a=before.split('\n'), b=after.split('\n');
  const rows=[];
  for(let i=0;i<Math.max(a.length,b.length)&&rows.length<60;i++) {
    if (a[i]!==b[i]) rows.push('L'+(i+1)+'  − '+(a[i]??'')+'\n    + '+(b[i]??''));
  }
  node(parent,'pre',rows.join('\n') || '预览范围内没有文本变化');
}
function replay(parent,recipe,vfs) {
  const card=node(parent,'details');
  node(card,'summary',recipe.language.toUpperCase()+' · '+new Date(recipe.at).toLocaleString()+' · '+recipe.inputs.length+' 份输入');
  node(card,'p','检查代码后运行。默认使用原版输入，替换文件仅用于本次沙箱，不写回工作区。Python 首次运行需下载依赖。');
  node(card,'pre',recipe.code);
  const bindings=recipe.inputs.map(f=>{
    const label=node(card,'label',f.name+' v'+f.version);
    const picker=node(label,'input');
    picker.type='file';
    return {f,picker};
  });
  const stdin=node(card,'textarea');
  stdin.value=recipe.stdin;
  stdin.placeholder='可修改标准输入 stdin';
  const result=node(card,'section');
  action(card,'换数据重新计算',async()=>{
    result.replaceChildren();
    const files=Object.create(null);
    let size=0;
    for (const {f,picker} of bindings) {
      const file=vfs.get(f.id);
      const orig=file?.version===f.version ? file : file?.versions.find(v=>v.version===f.version);
      const replacement=picker.files[0];
      if (!orig && !replacement) throw Error(f.name+' 原版本不可用，请选择替代文件');
      size+=replacement?.size ?? (orig.dataUrl?.length || orig.content.length);
      if (size>24*1024*1024) throw Error('复算输入过大');
      if (replacement) {
        if (/\.(csv|txt|md|js|py|json|tsv|html|xml|sql)$/i.test(f.name)) files[f.name]={content:await replacement.text()};
        else {
          const {bytesToBase64}=await import('./qai-vfs.mjs');
          files[f.name]={is_binary:true,base64:bytesToBase64(new Uint8Array(await replacement.arrayBuffer()))};
        }
      } else files[f.name]=orig.dataUrl ? {is_binary:true,base64:orig.dataUrl.split(',')[1]} : {content:orig.content};
    }
    const out=await executeInBrowserSandbox({...recipe,stdin:stdin.value,files,packages:[...recipe.packages,...(recipe.data_engine==='sqlite'?['sqlite3']:[])]});
    if (!out.ok) throw Error(out.error.message);
    node(result,'strong','原始 − / 本次 + · 对比前 12000 字符');
    diff(result,recipe.baseline,sandboxSummary(out.data));
    node(result,'pre',sandboxSummary(out.data));
    for (const a of out.data.raw_artifacts) action(result,'下载 '+a.filename,()=>download(a.filename,a.content,a.data_url));
  });
}

export function renderWork(root,work,opts) {
  const {state,vfs}=work;
  root.replaceChildren();
  const refresh=()=>renderWork(root,work,opts);
  if (opts.experiment) {
    node(root,'strong','已作为附件加入输入框，发送前可查看或移除');
    const {summary,plan,answers}=opts.experiment;
    node(root,'h3',plan.question);
    node(root,'p',answers.length+' 份结果');
    if (summary.votes) {
      plan.options.forEach((option,i)=>node(root,'article',option+' · '+summary.votes[i]+' 票'));
      node(root,'p','有 '+summary.first_position_votes+' 次选了排在前面的选项，选择用时中位数为 '+(summary.median_ms/1000).toFixed(1)+' 秒。');
    } else {
      node(root,'p',summary.unit);
      summary.paired_means.forEach(pair=>node(root,'article',plan.options.map((name,i)=>name+' '+pair[i]).join('　/　')));
    }
    node(root,'p',summary.note);
    action(root,'下载现场数据',()=>download('field.json',JSON.stringify(opts.experiment,null,2)));
  }
  if (!opts.busy && state.pending) action(root,'恢复上次中断的任务',()=>opts.resume(state.pending.prompt));
  if (!opts.busy && !opts.experiment) action(root,'更多工具',()=>{document.getElementById('qai-work').close();document.getElementById('lab-list').showModal();});
  const nav=node(root,'nav');
  const panel=node(root,'section');
  function files() {
    const input=node(panel,'input');
    input.placeholder='检索所有文本文件';
    const hits=node(panel,'div');
    input.oninput=()=>{
      hits.replaceChildren();
      for(const m of searchFiles(vfs,input.value)) node(hits,'pre',m.filename+' L'+m.line+' · '+m.text);
    };
    if (!vfs.list().length) node(panel,'p','上传附件或让 Agent 创建文件后，即可检索、比较和恢复版本。');
    for (const meta of vfs.list()) {
      const f=vfs.get(meta.file_id);
      const card=node(panel,'details');
      node(card,'summary',f.filename+' · v'+f.version+' · '+meta.size_label+' · '+f.source);
      action(card,'下载当前版本',()=>download(f.filename,f.content,f.dataUrl));
      if (f.content) node(card,'pre',f.content.slice(0,4000));
      for (const old of [...f.versions].reverse()) {
        const d=node(card,'details');
        node(d,'summary','v'+old.version+' → v'+f.version);
        if (!old.dataUrl) diff(d,old.content,f.content);
        if (!opts.busy && (old.content || old.dataUrl)) action(d,'恢复为新版本',async()=>{
          vfs.upsert({filename:f.filename,format:f.format,content:old.content,dataUrl:old.dataUrl,kind:old.kind,mime:old.mime});
          await work.commit(); refresh();
        });
      }
      if (!opts.busy) action(card,'删除文件',async()=>{
        if (!confirm('删除 '+f.filename+' 和历史版本？相关复算可能需要重新提供输入。')) return;
        vfs.remove(f.id); await work.commit(); refresh();
      });
    }
  }
  function ledger() {
    node(panel,'p','核对原文是否仍存在。逐字命中不代表论断成立。');
    for(const item of state.ledger) {
      const card=node(panel,'article');
      if (item.quote) {
        const q=auditQuote(vfs,item);
        const f=vfs.get(item.file_id);
        node(card,'strong',(q.found?'✓ L'+q.line:'引用已失效')+' · '+(f?.filename || '源文件已删除')+' → '+(vfs.get(item.report)?.filename || '报告已删除'),q.found?'':'field-error');
        node(card,'p',item.claim);
        node(card,'pre',item.quote);
        if(!q.found && f) {
          node(card,'pre','原行当前位置：'+(q.current_text_at_old_line || '已删除'));
          for(const hit of q.report_candidates) node(card,'p','报告可能受影响 · L'+hit.line+' '+hit.text);
          if (!opts.busy) action(card,'拟定修订任务',()=>opts.resume('检查报告 '+item.report+' 和来源 '+item.file_id+'，用 version_diff 对比 v'+item.version+'，核实失效引文。只修订有依据的结论，使用 cite_evidence 的 replace_quote 更新绑定，再 validate_artifact 并说明差异。'));
        }
      } else {
        node(card,'small',item.type==='search'?'搜索线索':('网页快照 '+(vfs.get(item.file_id)?.filename || '')+(item.truncated?' · 有截断':'')));
        if (/^https?:\/\//i.test(item.url)) {
          const a=node(card,'a',item.title || item.url);
          a.href=item.url; a.target='_blank'; a.rel='noreferrer';
        }
      }
    }
  }
  function recipes() {
    node(panel,'p','最近 6 次成功计算。让 Agent 用 run_code 读取数据并输出结果，之后就能换数据重跑。');
    for(const recipe of state.recipes) replay(panel,recipe,vfs);
  }
  const tabs=[['文件',files,vfs.list().length],['证据',ledger,state.ledger.length],['换数据复算',recipes,state.recipes.length]];
  tabs.forEach(([label,draw,count],i)=>{
    const b=action(nav,label+' '+count,()=>{
      for (const child of nav.children) child.ariaPressed=String(child===b);
      panel.replaceChildren(); draw();
    });
    if (!i) b.click();
  });
}
