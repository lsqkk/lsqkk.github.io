import {capabilities} from './qai-sandbox.mjs';
import {inventory,checkpoint,restore} from './qai-review.mjs';
import {findSkillByName,checkSkill} from './qai-skills.mjs';

const str={type:'string'}, num={type:'number'};
export async function removeBatch({vfs,onConfirmRequest,okRes,errRes},ids,reason) {
  if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(id=>!id||!vfs.get(id))) {
    return errRes('INVALID_ARGS','请核对待删除的文件列表（1–200 份）');
  }
  const files=[...new Map(ids.map(id=>{const f=vfs.get(id);return [f.id,f]})).values()];
  const preview=files.map(f=>f.filename+' · v'+f.version).join('\n');
  const decision=await onConfirmRequest?.({action:'删除 '+files.length+' 份文件及历史版本',danger:true,
    preview:preview+'\n\n'+(reason||'清理工作区文件')});
  if(!decision?.approved) return errRes('USER_REJECTED','已保留所有文件');
  for(const f of files) vfs.remove(f.id);
  return okRes({deleted_file_ids:files.map(f=>f.id),...(files.length===1?{deleted_file_id:files[0].id}:{})},'已删除 '+files.length+' 份');
}

function files(ctx) {
  const {add,vfs,workspace,okRes,errRes,onConfirmRequest}=ctx;
  add('workspace_tree','按来源统计文件并分页返回 [ID,名称,版本]。pattern 为按序匹配的关键词，可用 * 分隔。',
    {pattern:str,limit:num,offset:num},[],async args=>okRes(inventory(vfs,{...args,summary:true})));
  add('workspace_gc','仅清理匹配的沙箱文件。默认预览，apply=true 一次确认删除。before_ts 为毫秒。',
    {pattern:str,before_ts:num,apply:{type:'boolean'}},['pattern'],async args=>{
      if(!args.pattern?.trim()) return errRes('INVALID_ARGS','请指定文件关键词');
      const list=vfs.list().filter(f=>f.source==='sandbox'&&f.updated_at<(args.before_ts??Infinity)
        && f.filename.toLowerCase().includes(args.pattern.toLowerCase().replace(/^\*|\*$/g,''))).slice(0,200);
      if(!args.apply||!list.length) return okRes({dry_run:true,files:list.map(f=>f.filename)});
      return removeBatch(ctx,list.map(f=>f.file_id),'清理沙箱产物');
    },true);
  if(!workspace) return;
  add('snapshot','保存当前文件、引文和复算记录，本地保留最近三个快照。list=true 仅列出。',{label:str,list:{type:'boolean'}},[],async args=>{
    if(!args.list) checkpoint(workspace,args.label);
    return okRes({snapshots:(workspace.state.snapshots||[]).map(({id,at,label,files})=>({id,at,label,count:Object.keys(files).length}))});
  },true);
  add('restore','确认后恢复整个工作区文件、引文和复算，自动保留恢复前快照。',{snap_id:str},['snap_id'],async args=>{
    const snap=workspace.state.snapshots?.find(x=>x.id===args.snap_id);
    if(!snap) return errRes('NOT_FOUND','找不到快照');
    const d=await onConfirmRequest?.({action:'恢复快照 · '+snap.label,danger:true,
      preview:'替换全部工作区文件、引文及复算记录。当前状态会自动保存。\n'+Object.values(snap.files).map(f=>f.filename).join('\n')});
    return d?.approved?okRes({undo:restore(workspace,snap.id)}):errRes('USER_REJECTED','未恢复快照');
  },true);
}

function diagnostics({add,workspace,getUserSkills,okRes,errRes}) {
  add('estimate_cost','返回运行限制和本会话实际耗时、结果 token 估算。无样本时返回自测参考。',
    {tool:str,language:str},[],async ({tool='run_code',language='js'})=>{
      const samples=(workspace?.state.metrics||[]).filter(x=>x.name===tool&&x.ok&&(tool!=='run_code'||x.language===language));
      const mean=k=>Math.round(samples.reduce((sum,x)=>sum+x[k],0)/samples.length);
      return okRes({capabilities,samples:samples.length,expected_ms:samples.length?mean('ms'):null,
        result_tokens:samples.length?mean('tokens'):null,reference:tool==='run_code'?'环境自测 JS 18–42ms，Python 冷启动 26–60s，受网络和包影响':undefined});
    });
  for(const mode of ['skill_lint','skill_test']) add(mode,
    mode==='skill_lint'?'检查技能触发条件、反例、工具顺序、验收门和路由测试。':'运行技能的正反路由用例，不执行导入脚本。',
    {name:str},['name'],async ({name})=>{
      const user=getUserSkills?.()||[], skill=findSkillByName(name,user);
      if(!skill) return errRes('NOT_FOUND','找不到技能');
      const report=checkSkill(skill,user);
      return okRes(report,skill.name+' · '+report.score+' 分');
    });
}

function extraction({add,vfs,okRes,errRes}) {
  if(typeof document==='undefined') return;
  add('html_parse','从已保存的原始 HTML 按 CSS 选择器提取文本和属性，无脚本和联网。',{file_id:str,selector:str,attribute:str,limit:num,offset:num},['file_id','selector'],async args=>{
    const f=vfs.get(args.file_id);
    if(!f?.content) return errRes('NOT_FOUND','请用 fetch_url(save_raw:true) 保存原始 HTML');
    const template=document.createElement('template');
    template.innerHTML=f.content;
    template.content.querySelectorAll('script,style,noscript').forEach(n=>n.remove());
    try {
      const all=template.content.querySelectorAll(args.selector);
      const start=Math.max(0,Math.floor(args.offset)||0);
      const end=start+Math.min(100,Math.max(1,Math.floor(args.limit)||30));
      return okRes({total:all.length,next_offset:end<all.length?end:null,
        rows:Array.from(all).slice(start,end).map(n=>String(args.attribute?n.getAttribute(args.attribute)??'':n.textContent).trim().slice(0,500))});
    } catch { return errRes('INVALID_ARGS','请检查 CSS 选择器'); }
  });
}

// User-reviewed direct API requests never go through the relay, retries, cache or fallback.
export async function queryApi(args,confirm,signal) {
  let url;
  try { url=new URL(args.url); } catch { return {code:'INVALID_ARGS',error:'网址无效'}; }
  const method=args.method||'GET';
  const headers=new Headers({Accept:'application/json'});
  if(url.protocol!=='https:'||url.username||url.password||url.port||!/\.[a-z]{2,}$/i.test(url.hostname)
    || /\.(?:local|internal|localhost|home|lan)$/i.test(url.hostname)||!['GET','POST'].includes(method)) {
    return {code:'INVALID_ARGS',error:'仅支持公开 HTTPS 域名的 GET 或 POST'};
  }
  for(const [name,value] of Object.entries(args.headers||{})) {
    if(!/^(accept|accept-language)$/i.test(name)||typeof value!=='string'||!/^[\x20-\x7e]{1,160}$/.test(value)) {
      return {code:'INVALID_ARGS',error:'仅支持 Accept 和 Accept-Language，不接受凭证'};
    }
    headers.set(name,value);
  }
  let body;
  if(method==='POST') {
    headers.set('Content-Type','application/json');
    try { body=JSON.stringify(JSON.parse(args.body)); } catch { return {code:'INVALID_ARGS',error:'请提供 JSON 请求体'}; }
    if(body.length>12000) return {code:'INVALID_ARGS',error:'请求体超过 12000 字符'};
  } else if(args.body!=null) return {code:'INVALID_ARGS',error:'GET 不支持请求体'};
  const d=await confirm?.({action:method+' · 向 '+url.hostname+' 发送请求',danger:true,
    preview:[url.href,JSON.stringify(Object.fromEntries(headers)),body,'请核对目标与全部数据，拒绝任何含凭证或隐私的请求。'].join('\n')});
  if(!d?.approved) return {code:'USER_REJECTED',error:'用户未授权外部请求'};
  try {
    const res=await fetch(url,{method,headers,body,mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
    if(!res.ok) return {code:'HTTP_ERROR',error:'HTTP '+res.status};
    const reader=res.body?.getReader(), decoder=new TextDecoder();
    let size=0,content='';
    while(reader) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>1024*1024) { await reader.cancel(); return {code:'LIMIT',error:'响应超过 1 MiB'}; }
      content+=decoder.decode(value,{stream:true});
    }
    content+=decoder.decode();
    return {ok:true,data:{content,total_chars:content.length,truncated:false}};
  } catch { return {code:'CORS_OR_NETWORK',error:'请求结果未知，可能受跨域、网络或重定向限制，请勿自动重发'}; }
}

function verification({add,workspace,vfs,okRes,errRes}) {
  add('cross_check','比较最近两次 run_code 的单个数字 stdout。请对同一输入分别用 JS 和 Python 独立计算。',{tolerance:num},[],async args=>{
    const [a,b]=workspace?.state.recipes||[];
    const number=r=>r?.stdout?.trim() ? Number(r.stdout) : NaN;
    if(!Number.isFinite(number(a))||!Number.isFinite(number(b))||a.language===b.language)
      return errRes('INPUT_REQUIRED','需两次不同语言的计算，stdout 只输出一个有限数字');
    const signature=r=>JSON.stringify([r.stdin,r.inputs.map(f=>[f.id,f.version]).sort()]);
    if(signature(a)!==signature(b)) return errRes('INPUT_CHANGED','两次挂载的文件版本或 stdin 不一致');
    const delta=Math.abs(number(a)-number(b)), tolerance=Math.max(0,Number(args.tolerance)||0);
    const match=delta<=tolerance;
    return okRes({match,delta,tolerance,results:[a,b].map(r=>({language:r.language,value:number(r)})),
      note:'仅核对输出与输入版本，算法独立性需人工判断'},match?'数值一致':'计算不一致，请检查');
  });

  if(typeof document==='undefined') return;
  add('render_preview','在 375 和 1024 像素宽度测量静态 HTML 横向溢出。无脚本、外部资源和截图。',{file_id:str,code:str},[],async args=>{
    const html=args.code||vfs.get(args.file_id)?.content;
    if(!html||html.length>150000) return errRes('INVALID_ARGS','请提供 15 万字符以内的 HTML');
    const template=document.createElement('template');
    template.innerHTML=html;
    template.content.querySelectorAll('meta,script,base,link,iframe,frame,object,embed,form,video,audio,svg use').forEach(n=>n.remove());
    const frame=document.createElement('iframe');
    frame.setAttribute('sandbox','allow-same-origin');
    frame.style.cssText='position:fixed;left:-20000px;top:0;height:800px;border:0;visibility:hidden;pointer-events:none';
    frame.setAttribute('aria-hidden','true');
    document.body.append(frame);
    try {
      const doc=frame.contentDocument;
      const csp=doc.createElement('meta');
      csp.httpEquiv='Content-Security-Policy';
      csp.content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
      doc.head.append(csp);
      doc.body.append(doc.importNode(template.content,true));
      const views=[375,1024].map(width=>{
        frame.style.width=width+'px';
        const overflow=[];
        for(const el of doc.body.querySelectorAll('*')) {
          const rect=el.getBoundingClientRect();
          if(rect.width && (rect.right>width+1||rect.left< -1||el.clientWidth&&el.scrollWidth>el.clientWidth+1)) {
            overflow.push({tag:el.localName,text:el.textContent.trim().slice(0,50),right:Math.round(rect.right),scroll:el.scrollWidth});
            if(overflow.length===12) break;
          }
        }
        return {width,scroll_width:doc.documentElement.scrollWidth,overflow};
      });
      return okRes({views,static_only:true},views.some(v=>v.overflow.length)?'发现横向溢出':'未发现横向溢出');
    } finally { frame.remove(); }
  });
}

export function installWorkPlugins(ctx) {
  for(const install of [files,diagnostics,extraction,verification]) install(ctx);
}
