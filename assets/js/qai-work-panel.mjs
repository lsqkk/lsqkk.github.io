import {checkpoint,restore,review,manifest} from './qai-review.mjs';
import {auditQuote,searchFiles,undoWrites} from './qai-workspace.mjs';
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
function replay(parent,recipe,vfs,opts) {
  const card=node(parent,'details',null,'work-run');
  node(card,'summary',recipe.language.toUpperCase()+' · '+new Date(recipe.at).toLocaleString()+' · '+recipe.inputs.length+' 份输入');
  node(card,'p','可以替换输入文件做一次试算。原件会保留，运行前请检查代码。','work-muted');
  const source=node(card,'details',null,'work-source');
  node(source,'summary','查看代码');
  node(source,'pre',recipe.code);
  if(!opts.busy && opts.createSkill) action(card,'存为技能草稿',()=>{
    const trigger='replay-'+recipe.at.toString(36);
    const label='复用分析 '+trigger.slice(-5);
    const spec={use:[label],avoid:['仅解释'],toolchain:['list_files','run_code'],gates:['先核对输入结构，再对比结果'],
      evals:[{input:'/'+trigger,expected:true},{input:label,expected:true},{input:'仅解释'+label,expected:false}]};
    opts.createSkill({name:label,trigger,description:'使用新文件重复这次计算',
      prompt:['检查新输入的文件名和列名，根据当前数据调整下方代码。先在探索模式运行，核对后再交付。','依赖 '+JSON.stringify(recipe.packages),
        '\x60\x60\x60'+recipe.language,recipe.code,'\x60\x60\x60','\x60\x60\x60qai-eval',JSON.stringify(spec,null,2),'\x60\x60\x60'].join('\n')});
  });
  const bindings=recipe.inputs.map(f=>{
    const label=node(card,'label',null,'work-binding');
    node(label,'span',f.name+'  ·  v'+f.version);
    const status=node(label,'span','替换');
    const picker=node(label,'input');
    picker.type='file';
    picker.setAttribute('aria-label','替换 '+f.name);
    picker.onchange=()=>{status.textContent=picker.files[0]?.name||'替换';};
    return {f,picker};
  });
  const settings=node(card,'details',null,'work-source');
  node(settings,'summary','标准输入');
  const stdin=node(settings,'textarea');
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
    node(result,'strong','变化对比　− 原始　+ 本次');
    diff(result,recipe.baseline,sandboxSummary(out.data));
    const raw=node(result,'details');
    node(raw,'summary','本次输出（节选）');
    node(raw,'pre',sandboxSummary(out.data));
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
  if (!topActions.children.length) topActions.remove();

  const nav=node(root,'div',null,'work-tabs');
  const panel=node(root,'div',null,'work-body');
  function clipForm() {
    if(opts.busy)return;
    const clip=node(panel,'details',null,'work-card work-clip');
    node(clip,'summary','摘录网页选段');
    node(clip,'p','粘贴你在网页上看到的原文。只保存你选择的内容，分析时模型可读取。','work-muted');
    const url=node(clip,'input');
    url.type='url'; url.placeholder='来源网址 https://…';
    const text=node(clip,'textarea');
    text.placeholder='粘贴原文，去掉个人信息和凭证';
    text.rows=4;
    action(clip,'保存到证据',async()=>{
      const link=new URL(url.value);
      if(!/^https?:$/.test(link.protocol)||link.username||link.password||!text.value.trim()) throw Error('请填写公开网址和原文');
      link.hash=''; link.search='';
      const {file}=vfs.upsert({filename:'摘录-'+Date.now()+'.txt',source:'clip',content:text.value});
      work.record('ledger',{type:'clip',url:link.href,title:link.hostname+' · 手动摘录',file_id:file.id,version:file.version,at:Date.now()});
      await work.commit(); refresh();
    });
  }
  function files() {
    if(!opts.busy&&state.lastWrites?.length)action(panel,'撤销上次写入 · '+state.lastWrites.length+' 份文件',async()=>{
      if(!confirm('仅撤销下列工作区文件的写入，已下载的副本不受影响。\n'+state.lastWrites.map(w=>(w.prior?'恢复 ':'移除 ')+w.name).join('\n')))return;
      await undoWrites(work);
      refresh();
    });
    clipForm();
    const list=vfs.list();
    if (list.length) {
      const input=node(panel,'input',null,'work-search-input');
      input.placeholder='按文件名或内容查找';
      const hits=node(panel,'div',null,'work-search-hits');
      input.oninput=()=>{
        hits.replaceChildren();
        const q=input.value.trim();
        const cards=Array.from(panel.querySelectorAll('.work-card:not(.work-clip)'));
        cards.forEach((card,i)=>{card.hidden=!!q&&!list[i].filename.toLowerCase().includes(q.toLowerCase());});
        if (!q) return;
        const found=searchFiles(vfs,q);
        if (!found.length && cards.every(c=>c.hidden)) { node(hits,'p','未找到匹配行','work-muted'); return; }
        for(const m of found.slice(0,24)) node(hits,'pre',m.filename+' :'+m.line+'  '+m.text,'work-hit-line');
      };
    } else {
      const empty=node(panel,'div',null,'work-empty');
      node(empty,'strong','这个对话还没有文件');
      node(empty,'p','上传资料或让助手生成文件，就能在这里继续编辑。');
      if(!opts.busy) action(empty,'选择文件',()=>{
        document.getElementById('qai-work-panel').hidden=true;
        document.getElementById('file-input').click();
      });
      return;
    }
    for (const meta of list) {
      const f=vfs.get(meta.file_id);
      const card=node(panel,'details',null,'work-card');
      const sum=node(card,'summary',null,'work-file-sum');
      node(sum,'span',f.filename,'work-file-name');
      node(sum,'span','v'+f.version+' · '+meta.size_label,'work-file-meta');
      card.addEventListener('toggle',()=>{
      if(!card.open||card.querySelector('.work-card-body'))return;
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
      if(f.dataUrl&&/^data:image\/(?:jpeg|png|webp);base64,/i.test(f.dataUrl)){
        const image=node(body,'img');image.src=f.dataUrl;image.alt=f.filename;image.style.width='100%';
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
      });
    }
  }
  function ledger() {
    for(const meta of vfs.list().filter(f=>['md','txt','word'].includes(f.format)&&!['clip','web','upload'].includes(f.source))) {
      const f=vfs.get(meta.file_id);
      const audit=review(f,state.ledger.filter(q=>q.report===f.id).map(q=>auditQuote(vfs,q)));
      if(!audit.total) continue;
      const card=node(panel,'article',null,'work-card work-audit');
      node(card,'strong',f.filename);
      node(card,'p','数字已绑定 '+audit.covered+' / '+audit.total+' · 仅检查逐字匹配','work-muted');
      const meter=node(card,'progress');
      meter.max=audit.total; meter.value=audit.covered;
      meter.setAttribute('aria-label','数字引文覆盖');
      for(const group of audit.possible_conflicts) {
        node(card,'p','相似表述的数字不同，请核对时间与口径','work-status-err');
        for(const item of group) node(card,'p',(vfs.get(item.source)?.filename||item.source)+' · '+item.claim,'work-muted');
      }
      if(audit.missing) {
        const list=node(card,'details');
        node(list,'summary',audit.missing+' 处待核对');
        for(const gap of audit.gaps) node(list,'p','L'+gap.line+' · '+gap.value+'　'+gap.context,'work-muted');
        if(!opts.busy) action(card,'请助手逐项核实',()=>opts.resume('先 validate_artifact 检查报告 '+f.id+' 的 coverage.gaps。逐项核对来源，原文支持的用 cite_evidence 绑定，推算值列公式，缺证据的标明。'));
      }
    }
    if (!state.ledger.length && !panel.children.length) {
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
    for(const recipe of state.recipes) replay(panel,recipe,vfs,opts);
  }
  function history() {
    const box=node(panel,'section',null,'work-card work-audit');
    node(box,'strong','工作区快照');
    node(box,'p','本机保留最近 3 份文件、证据和复算记录。恢复前会自动保存当前状态。','work-muted');
    if(!opts.busy) action(box,'保存当前状态',async()=>{
      checkpoint(work,'手动保存'); await work.commit(); refresh(); navAfterRefresh();
    });
    for(const snap of state.snapshots||[]) {
      const row=node(box,'details');
      node(row,'summary',snap.label+' · '+Object.keys(snap.files).length+' 份 · '+new Date(snap.at).toLocaleString());
      node(row,'p',Object.values(snap.files).map(f=>f.filename+' v'+f.version).join('、')||'空工作区','work-muted');
      if(!opts.busy) action(row,'恢复快照',async()=>{
        if(!confirm('将替换当前工作区的文件、证据和复算记录，聊天消息不变。继续？')) return;
        restore(work,snap.id); await work.commit(); refresh();
      });
    }
    const stats=node(panel,'section',null,'work-card work-audit');
    node(stats,'strong','最近运行');
    const routes=state.routes?.map(s=>s.name+'（'+s.reason+'）').join(' → ');
    if(routes) node(stats,'p',routes,'work-muted');
    const rounds=state.rounds||[];
    if(rounds.length) node(stats,'p','本会话最近 '+rounds.length+' 次任务平均 '+(rounds.reduce((a,b)=>a+b,0)/rounds.length).toFixed(1)+' 轮','work-muted');
    const sums=new Map();
    for(const m of state.metrics||[]) {
      const name=m.language||m.name;
      const c=sums.get(name)||{name,ms:0,tokens:0,count:0,failed:0};
      c.ms+=m.ms; c.tokens+=m.tokens; c.count++; if(!m.ok) c.failed++;
      sums.set(name,c);
    }
    for(const c of [...sums.values()].sort((a,b)=>b.ms-a.ms).slice(0,5)) {
      node(stats,'p',c.name+' × '+c.count+' · '+(c.ms/1000).toFixed(2)+' s · 约 '+c.tokens+' tokens'+(c.failed?' · '+c.failed+' 次失败':''),'work-muted');
    }
    node(stats,'p','清单含来源、引文、脚本与标准输入，分享前请检查隐私。','work-muted');
    action(stats,'下载复算清单',()=>download('manifest.json',JSON.stringify(manifest(work),null,2)));
  }
  function navAfterRefresh(){root.querySelector('.work-tabs')?.lastElementChild?.click();}
  const tabs=[['文件',files,vfs.list().length],['证据',ledger,state.ledger.length],['复算',recipes,state.recipes.length],['记录',history,state.snapshots?.length||0]];
  tabs.forEach(([label,draw,count],i)=>{
    const b=document.createElement('button');
    b.type='button';
    b.className='work-tab-btn';
    node(b,'span',label);
    if(count)node(b,'span',String(count),'work-tab-count');
    b.onclick=()=>{
      for (const child of nav.children) {
        child.classList.toggle('active',child===b);
        child.setAttribute('aria-pressed',String(child===b));
      }
      root.scrollTop=0;
      panel.replaceChildren(); draw();
    };
    nav.append(b);
    if (!i) b.click();
  });
}
