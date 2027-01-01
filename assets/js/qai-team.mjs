import {quotaHeaders,quotaLoginUrl} from './quota-session.mjs';

const base='__API_BASE__';
const labels={queued:'已排队',working:'处理中',merging:'准备交付',done:'已完成',failed:'未完成',cancelled:'已取消'};
const pending=t=>['queued','working','merging'].includes(t.state);
const time=ts=>new Date(ts).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
function identity(){
  try {
    const token=quotaHeaders().Authorization.split(' ')[1].split('.')[0];
    const id=JSON.parse(atob(token.replace(/-/g,'+').replace(/_/g,'/'))).sub;
    if(/^[a-f0-9]{64}$/.test(id)) return id;
  }catch{}
  return '';
}

export async function taskRequest(body,signal) {
  if(body.op==='start'&&JSON.parse(localStorage.getItem('quark_llm_params')||'{}')?.multiAgent===false)
    body={...body,mode:body.mode==='learn'?'solo-learn':'solo'};
  const headers=quotaHeaders();
  if(!headers.Authorization) throw Error('请登录后使用后台协作');
  const res=await fetch(base+'/api/qai-tasks',{method:'POST',credentials:'omit',redirect:'error',
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body),
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});
  if(headers.Authorization!==quotaHeaders().Authorization) throw Error('账号已切换');
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data||data.error) throw Error(data?.error||'后台暂时不可用，请刷新查看进度');
  return data;
}

function prefs(){
  const user=identity();
  if(!user) return [];
  try {return JSON.parse(localStorage.getItem('qai-methods:'+user)||'[]').filter(x=>x.until>Date.now());}
  catch {return [];}
}
function save(items) {
  const user=identity();
  if(!user) throw Error('请重新登录');
  localStorage.setItem('qai-methods:'+user,JSON.stringify(items.slice(0,16)));
}
export function activeMethods(text) {
  return prefs().filter(x=>x.enabled&&text.toLowerCase().includes(x.trigger.toLowerCase())).slice(0,3)
    .map(({trigger,rule})=>({trigger,rule}));
}

export function el(parent,tag,text,style){
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(style)n.className=style;
  parent.append(n);
  return n;
}
export function button(parent,label,fn,style){
  const b=el(parent,'button',label,style);
  b.type='button';
  b.onclick=async()=>{
    b.disabled=true;
    parent.querySelector(':scope > .studio-error')?.remove();
    try {await fn();} catch(e){el(parent,'p',e.message,'studio-error').role='alert';}
    finally {if(b.dataset.locked!=='yes') b.disabled=false;}
  };
  return b;
}
export function dialog(title) {
  const d=el(document.body,'dialog',null,'qai-studio');
  const header=el(d,'header');
  const h=el(header,'h2',title);
  d.setAttribute('aria-label',title);
  button(header,'×',()=>d.close(),'studio-close').setAttribute('aria-label','关闭');
  d.onclose=()=>d.remove();
  d.showModal();
  return {d,h,main:el(d,'section')};
}
export function login(root){
  el(root,'p','登录后使用，已有任务跟随账号。');
  el(root,'a','登录博客账号 →').href=quotaLoginUrl();
}
function fillInput(text){
  const input=document.getElementById('user-input');
  input.value=[input.value,text].filter(Boolean).join('\n\n');
  input.dispatchEvent(new Event('input'));
  input.focus();
}
function dropdown(parent,choices,label) {
  const select=el(parent,'select');
  select.setAttribute('aria-label',label);
  for(const [value,name] of Object.entries(choices)) el(select,'option',name).value=value;
  return select;
}

export function openTeam(seed={}) {
  const {d,main}=dialog('后台任务');
  const user=identity();
  if(!user){login(main);return;}
  const check=()=>{if(identity()!==user||!d.open) throw Error('请重新打开协作');};
  const editor=el(main,'div');
  const choices=el(editor,'div',null,'studio-line');
  const mode=dropdown(choices,{write:'处理文字',learn:'记住一次纠正'},'任务类型');
  const delay=dropdown(choices,{0:'立即开始',10:'10 分钟后',60:'1 小时后',360:'6 小时后'},'开始时间');
  el(editor,'small','只处理文字，关页后继续。需要查网页、使用文件或分工时，直接在对话里发任务。');
  const goal=el(editor,'textarea');
  goal.maxLength=4000;goal.rows=5;goal.setAttribute('aria-label','任务内容');
  mode.onchange=()=>{
    goal.placeholder=mode.value==='learn'?'例如，周报只保留进展、风险和需要谁决定。':'任务和所需文字材料';
  };
  function draft(kind,text){
    mode.value=['learn','solo-learn'].includes(kind)?'learn':'write';mode.onchange();goal.value=text;d.scrollTop=0;
  }
  draft(seed.mode,seed.goal||document.getElementById('user-input').value);
  const actions=el(editor,'div',null,'studio-line');
  const start=button(actions,'交给后台',async()=>{
    check();
    if(!goal.value.trim()||goal.value.length>4000) throw Error('请输入 1–4000 字');
    clearTimeout(timer);
    ++seq;
    const job=await taskRequest({op:'start',goal:goal.value,mode:mode.value,delay:Number(delay.value)});
    goal.value='';
    noteTask(job);
    await refresh();
  },'studio-primary');
  el(editor,'small','上框文字发给站点与 DeepSeek，结果保留至提交后 24 小时，每账号 24 小时内最多 3 次。请勿填入敏感信息。');
  const toolbar=el(main,'div',null,'studio-line');
  const title=el(toolbar,'h3','最近任务');
  const feed=el(main,'div');
  const methods=el(main,'section');
  function library(){
    methods.replaceChildren();
    if(!prefs().length)return;
    el(methods,'h3','这台设备上的习惯');
    for(const item of prefs()){
      const row=el(methods,'details');
      el(row,'summary',item.trigger+' · '+(item.enabled?'启用':'暂停')+' · '+new Date(item.until).toLocaleDateString()+' 到期');
      el(row,'p',item.rule);
      button(row,item.enabled?'暂停':'启用',()=>{check();save(prefs().map(x=>x.id===item.id?{...x,enabled:!x.enabled}:x));library();});
      if(item.previous)button(row,'还原上版',()=>{check();save(prefs().map(x=>x.id===item.id?{...x,rule:x.previous,previous:null}:x));library();});
      button(row,'忘记',()=>{check();save(prefs().filter(x=>x.id!==item.id));library();});
    }
  }
  function adopt(row,task) {
    el(row,'small','仅在 Work 消息包含下列关键词时参考，保留 90 天。同名习惯可回退一版。');
    const trigger=el(row,'input');trigger.placeholder='触发词，例如 周报';trigger.maxLength=32;
    const rule=el(row,'textarea');rule.value=task.result;rule.rows=4;rule.maxLength=400;
    button(row,'采用这条习惯',()=>{
      check();
      const key=trigger.value.trim().toLowerCase(),text=rule.value.trim();
      if(key.length<2||!text||text.length>400)throw Error('请填写至少两个字的触发词和 400 字内的做法');
      const old=prefs().find(x=>x.trigger===key);
      save([{id:crypto.randomUUID(),trigger:key,rule:text,previous:old?.rule,enabled:true,until:Date.now()+90*86400000},
        ...prefs().filter(x=>x.trigger!==key)]);
      library();methods.scrollIntoView({block:'nearest'});
    });
  }
  function show(task,opened){
    const row=el(feed,'details');
    row.dataset.id=task.id;row.open=opened;
    const summary=el(row,'summary');
    el(summary,'span',task.goal.slice(0,44));
    el(summary,'small',time(task.due)+' · '+labels[task.state]);
    if(task.goal.length>44)el(row,'p',task.goal);
    if(task.result) {
      if(['learn','solo-learn'].includes(task.mode))adopt(row,task);
      else {
        el(row,'div',task.result,'studio-result');
        button(row,'带回对话',()=>{check();d.close();fillInput(task.result);});
        button(row,'告诉它哪里要改',()=>draft('learn','我希望改掉的地方：\n\n原稿：\n'+task.result));
      }
    }
    let notes;
    if(task.a&&!task.b)try{notes=JSON.parse(task.a);}catch{}
    if(Array.isArray(notes))for(const note of notes){
      const alt=el(row,'details');
      el(alt,'summary',note.name+' · '+note.goal);
      el(alt,'div',note.report,'studio-result');
    }
    else for(const key of ['a','b'])if(task[key]){
      const alt=el(row,'details');
      el(alt,'summary',({decide:['提案','反方'],write:['初稿 A','初稿 B'],learn:['做法','例外']})[task.mode][key==='a'?0:1]);
      el(alt,'div',task[key],'studio-result');
      button(alt,'用这版',()=>{check();d.close();fillInput(task[key]);});
      if(task.mode==='write'&&task.a&&task.b)button(alt,'从选择中学习',()=>draft('learn','我的理由：\n\n喜欢：'+task[key].slice(0,1750)+'\n不喜欢：'+task[key==='a'?'b':'a'].slice(0,1750)));
    }
    if(task.state==='failed')el(row,'p','未取得完整终稿。可以取回原文后缩短任务。');
    if(!pending(task))button(row,'取回原文',()=>draft(task.mode,task.goal));
    button(row,pending(task)?'取消任务':'删除记录',async()=>{
      check();
      if(!confirm(pending(task)?'停止这次任务？已提交的额度不会退回。':'永久删除这次任务和草稿？'))return;
      await taskRequest({op:pending(task)?'cancel':'delete',id:task.id});await refresh();
    });
  }
  let timer,seq=0,signature;
  async function refresh(){
    clearTimeout(timer);
    const n=++seq;
    const {tasks}=await taskRequest({op:'list'});
    if(!d.open||n!==seq)return;
    check();
    const next=JSON.stringify(tasks);
    if(next!==signature){
      const open=new Set([...feed.querySelectorAll('details[open]')].map(x=>x.dataset.id));
      const first=signature===undefined;
      signature=next;
      feed.replaceChildren();
      tasks.forEach((t,i)=>show(t,open.has(t.id)||(!i&&(first||pending(t)))));
      start.disabled=tasks.some(pending);
      start.dataset.locked=start.disabled?'yes':'no';
      title.textContent=tasks.length?'最近任务':'还没有后台任务';
    }
    if(tasks.some(pending))timer=setTimeout(()=>refresh().catch(error),5000);
    else document.getElementById('qai-team').removeAttribute('data-alert');
  }
  function error(e){
    if(!d.open)return;
    title.textContent=e.message;
    if(!feed.children.length)el(feed,'a','重新登录 →').href=quotaLoginUrl();
  }
  button(toolbar,'刷新',refresh);
  function sync(){if(identity()!==user)d.close();}
  window.addEventListener('storage',sync);
  d.addEventListener('close',()=>{
    clearTimeout(timer);
    window.removeEventListener('storage',sync);
  });
  library();void refresh().catch(error);
}

let watcher;
export function noteTask(job){
  if(!identity())return;
  localStorage.setItem('qai-latest:'+identity(),job.id);
  watchTask();
}
export function watchTask(){
  clearTimeout(watcher);
  const owner=identity();
  const id=owner&&localStorage.getItem('qai-latest:'+owner);
  if(!id)return;
  const badge=document.getElementById('qai-team');
  if(!badge)return;
  taskRequest({op:'get',id}).then(({task})=>{
    if(identity()!==owner)return;
    badge.dataset.alert=pending(task)?'busy':'done';
    badge.title='后台任务 · '+labels[task.state];
    if(pending(task))watcher=setTimeout(watchTask,Math.max(10000,task.due-Date.now()));
    else localStorage.removeItem('qai-latest:'+owner);
  }).catch(()=>{badge.title='打开查看后台任务';});
}
