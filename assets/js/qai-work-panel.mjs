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
    const expBox=node(root,'div',null,'work-card work-exp-card');
    node(expBox,'div','已作为附件加入输入框','work-card-badge');
    const {summary,plan,answers}=opts.experiment;
    node(expBox,'h4',plan.question,'work-card-title');
    node(expBox,'p',answers.length+' 份回传样本','work-muted');
    if (summary.votes) {
      plan.options.forEach((option,i)=>node(expBox,'div',option+' · '+summary.votes[i]+' 票','work-stat-row'));
      node(expBox,'p','首项选择 '+summary.first_position_votes+' 次 · 用时中位数 '+(summary.median_ms/1000).toFixed(1)+'s','work-muted');
    } else {
      node(expBox,'p',summary.unit,'work-muted');
      summary.paired_means.forEach(pair=>node(expBox,'div',plan.options.map((name,i)=>name+' '+pair[i]).join(' / '),'work-stat-row'));
    }
    if (summary.note) node(expBox,'p',summary.note,'work-muted');
    action(expBox,'下载数据 JSON',()=>download('field.json',JSON.stringify(opts.experiment,null,2)));
  }
  const topActions=node(root,'div',null,'work-top-actions');
  if (!opts.busy && state.pending) action(topActions,'恢复上次中断任务',()=>opts.resume(state.pending.prompt));
  if (!opts.busy && !opts.experiment) action(topActions,'实验工具',()=>{
    const drawer=document.getElementById('qai-work-panel');
    if (drawer) drawer.hidden=true;
    document.getElementById('lab-list')?.showModal();
  });
  if (!topActions.children.length) topActions.remove();

  const nav=node(root,'div',null,'work-tabs');
  const panel=node(root,'div',null,'work-body');

  function files() {
    const list=vfs.list();
    if (list.length) {
      const input=node(panel,'input',null,'work-search-input');
      input.placeholder='检索工作区文本内容…';
      const hits=node(panel,'div',null,'work-search-hits');
      input.oninput=()=>{
        hits.replaceChildren();
        const q=input.value.trim();
        if (!q) return;
        const found=searchFiles(vfs,q);
        if (!found.length) { node(hits,'p','未找到匹配行','work-muted'); return; }
        for(const m of found.slice(0,24)) node(hits,'pre',m.filename+' :'+m.line+'  '+m.text,'work-hit-line');
      };
    } else {
      node(panel,'p','当前会话暂无工作区文件。上传文档或让助手生成产物后，将在此集中管理版本。','work-empty');
      return;
    }
    for (const meta of list) {
      const f=vfs.get(meta.file_id);
      const card=node(panel,'details',null,'work-card');
      const sum=node(card,'summary',null,'work-file-sum');
      node(sum,'span',f.filename,'work-file-name');
      node(sum,'span','v'+f.version+' · '+meta.size_label,'work-file-meta');
      const body=node(card,'div',null,'work-card-body');
      const row=node(body,'div',null,'work-btn-row');
      action(row,'下载',()=>download(f.filename,f.content,f.dataUrl));
      if (!opts.busy) {
        const delBtn=action(row,'删除',async()=>{
          if (!confirm('删除 '+f.filename+' 及历史版本？')) return;
          vfs.remove(f.id); await work.commit(); refresh();
        });
        delBtn.classList.add('work-btn-danger');
      }
      if (f.content) node(body,'pre',f.content.slice(0,4000),'work-code-preview');
      for (const old of [...f.versions].reverse()) {
        const d=node(body,'details',null,'work-ver-diff');
        node(d,'summary','版本对比 v'+old.version+' → v'+f.version);
        if (!old.dataUrl) diff(d,old.content,f.content);
        if (!opts.busy && (old.content || old.dataUrl)) action(d,'恢复此版本',async()=>{
          vfs.upsert({filename:f.filename,format:f.format,content:old.content,dataUrl:old.dataUrl,kind:old.kind,mime:old.mime});
          await work.commit(); refresh();
        });
      }
    }
  }
  function ledger() {
    if (!state.ledger.length) {
      node(panel,'p','暂无引文绑定与网页来源记录。','work-empty');
      return;
    }
    for(const item of state.ledger) {
      const card=node(panel,'article',null,'work-card');
      if (item.quote) {
        const q=auditQuote(vfs,item);
        const f=vfs.get(item.file_id);
        node(card,'div',(q.found?'L'+q.line+' 已定位':'引文已变更')+' · '+(f?.filename || '源文件已移除')+' → '+(vfs.get(item.report)?.filename || '报告已移除'),q.found?'work-status-ok':'work-status-err');
        node(card,'p',item.claim,'work-claim');
        node(card,'pre',item.quote,'work-quote');
        if(!q.found && f) {
          node(card,'pre','当前内容：'+(q.current_text_at_old_line || '已删除'),'work-quote');
          for(const hit of q.report_candidates) node(card,'p','关联行 L'+hit.line+'：'+hit.text,'work-muted');
          if (!opts.busy) action(card,'发起修订',()=>opts.resume('检查报告 '+item.report+' 和来源 '+item.file_id+'，用 version_diff 对比 v'+item.version+'，核实失效引文并更新绑定，再 validate_artifact。'));
        }
      } else {
        node(card,'div',item.type==='search'?'搜索来源':('网页快照 '+(vfs.get(item.file_id)?.filename || '')+(item.truncated?' · 已截断':'')),'work-card-badge');
        if (/^https?:\/\//i.test(item.url)) {
          const a=node(card,'a',item.title || item.url,'work-link');
          a.href=item.url; a.target='_blank'; a.rel='noreferrer';
        }
      }
    }
  }
  function recipes() {
    if (!state.recipes.length) {
      node(panel,'p','暂无可复算记录。通过代码沙箱分析文件后，可在此替换数据重新运行。','work-empty');
      return;
    }
    for(const recipe of state.recipes) replay(panel,recipe,vfs);
  }
  const tabs=[['文件',files,vfs.list().length],['证据',ledger,state.ledger.length],['复算',recipes,state.recipes.length]];
  tabs.forEach(([label,draw,count],i)=>{
    const b=document.createElement('button');
    b.type='button';
    b.className='work-tab-btn';
    b.innerHTML=`<span>${label}</span><span class="work-tab-count">${count}</span>`;
    b.onclick=()=>{
      for (const child of nav.children) child.classList.toggle('active',child===b);
      panel.replaceChildren(); draw();
    };
    nav.append(b);
    if (!i) b.click();
  });
}
