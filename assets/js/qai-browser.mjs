import {quotaHeaders} from './quota-session.mjs';
import {el,button,dialog,login} from './qai-team.mjs';

const base='__API_BASE__';
function publicLink(raw,from){
  try {
    const u=new URL(raw,from);
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.href.length>2048)return;
    if([...u.searchParams.keys()].some(k=>/password|session|auth|token|secret|signature|api.?key/i.test(k)))return;
    u.hash='';
    return u.href;
  } catch {}
}

// Template content stays inert. Only strings and approved HTTPS destinations leave it.
export function readPage(html,url){
  const template=document.createElement('template');
  template.innerHTML=html;
  const doc=template.content;
  doc.querySelectorAll('script,style,svg,iframe,noscript,object,embed,template,[hidden],[aria-hidden="true"]').forEach(n=>n.remove());
  const title=doc.querySelector('title,h1')?.textContent.trim().slice(0,120)||new URL(url).hostname;
  const links=[],seen=new Set();
  for(const anchor of doc.querySelectorAll('a[href]')){
    const raw=anchor.getAttribute('href')?.trim();
    const href=raw&&!raw.startsWith('#')&&publicLink(raw,url);
    const label=(anchor.textContent.trim()||anchor.getAttribute('aria-label')||anchor.title||'').replace(/\s+/g,' ').slice(0,90);
    if(!href||!label||href===url||seen.has(href))continue;
    seen.add(href);
    links.push({index:links.length+1,label,href});
    if(links.length===80)break;
  }
  let search;
  for(const form of doc.querySelectorAll('form')){
    if((form.getAttribute('method')||'get').toLowerCase()!=='get'||form.querySelector('input[type=password]'))continue;
    const input=form.querySelector('input[name=q],input[name=search],input[name=query],input[name=s]');
    const href=publicLink(form.getAttribute('action')||url,url);
    if(input&&href&&new URL(href).origin===new URL(url).origin){
      search={href,key:input.getAttribute('name')};break;
    }
  }
  doc.querySelectorAll('input,textarea,select,button,head,title').forEach(n=>n.remove());
  const body=doc.querySelector('main,article,[role=main]')||doc;
  body.querySelectorAll('p,div,li,h1,h2,h3,h4,section,br,tr').forEach(n=>n.append('\n'));
  const text=body.textContent.replace(/[ \t]+/g,' ').replace(/ *\n[ \n]*/g,'\n').trim().slice(0,40000);
  if(!text&&!links.length)throw Error('没有可读内容。可打开原网页，选择「截取画面」。');
  return {url,title,text,links,search};
}

export function navigatorSession(){
  let history=[],identity;
  return async function move(args,approve,signal){
    const headers=quotaHeaders();
    if(!headers.Authorization)throw Error('请登录后使用网页操作');
    if(identity!==headers.Authorization)history=[];
    identity=headers.Authorization;
    const page=history.at(-1);
    if(args.action==='back'){
      if(history.length<2)throw Error('已经是第一页');
      history.pop();return history.at(-1);
    }
    if(args.action==='read'&&page)return page;
    let url;
    if(args.action==='open')url=publicLink(args.url);
    if(args.action==='click')url=page?.links.find(x=>x.index===args.index)?.href;
    if(args.action==='search'&&page?.search&&args.query?.trim()){
      const u=new URL(page.search.href);
      u.searchParams.set(page.search.key,args.query.trim().slice(0,180));url=publicLink(u.href);
    }
    if(!url)throw Error('该操作不可用，请核对网页地址、链接编号或搜索框');
    if(approve&&!(await approve({action:'访问公开网页 · '+new URL(url).hostname,preview:'仅公开 GET，不携带网页登录状态。请检查网址及参数。\n'+url}))?.approved)throw Error('用户取消访问，请勿重试');
    if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
    const res=await fetch(base+'/api/resources?'+new URLSearchParams({resourceRoute:'qai-fetch',url,raw:'1',max_chars:'200000'}),
      {headers,credentials:'omit',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
    const data=await res.json();
    if(!res.ok||typeof data.content!=='string')throw Error(data.error||'读取失败');
    const final=publicLink(data.url||url);
    if(!final||quotaHeaders().Authorization!==headers.Authorization)throw Error('页面地址或账号已变化');
    const next={...readPage(data.content,final),truncated:!!data.truncated||data.content.length>40000};
    history=[...history.slice(-7),next];
    return next;
  };
}

async function capture(){
  const stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:4},audio:false});
  const video=document.createElement('video');
  try{
    video.muted=true;video.srcObject=stream;
    await Promise.race([video.play(),new Promise((_,reject)=>setTimeout(()=>reject(Error('无法取得画面')),4500))]);
    await new Promise(resolve=>setTimeout(resolve,220));
    const c=document.createElement('canvas');
    const scale=Math.min(1,1800/Math.max(video.videoWidth,video.videoHeight));
    c.width=Math.round(video.videoWidth*scale);c.height=Math.round(video.videoHeight*scale);
    if(!c.width||!c.height)throw Error('无法读取画面');
    c.getContext('2d').drawImage(video,0,0,c.width,c.height);
    return c;
  }finally{stream.getTracks().forEach(t=>t.stop());video.srcObject=null;}
}

function reviewShot(root,canvas,accept){
  root.replaceChildren();
  const original=canvas;
  let current=original;
  const stage=el(root,'div',null,'shot-stage');
  const mark=el(stage,'span');
  let from,to;
  const draw=()=>{
    stage.replaceChildren(current,mark);mark.hidden=true;
    current.style.touchAction='none';
    const xy=e=>{
      const r=current.getBoundingClientRect();
      return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))];
    };
    current.onpointerdown=e=>{current.setPointerCapture(e.pointerId);from=xy(e);to=null;};
    current.onpointermove=e=>{
      if(!from)return;
      to=xy(e);
      mark.hidden=false;
      mark.style.cssText='left:'+Math.min(from[0],to[0])*100+'%;top:'+Math.min(from[1],to[1])*100+'%;width:'+Math.abs(from[0]-to[0])*100+'%;height:'+Math.abs(from[1]-to[1])*100+'%';
    };
    current.onpointercancel=()=>{from=null;mark.hidden=true;};
    current.onpointerup=()=>{
      if(from&&to){
        const c=document.createElement('canvas');
        c.width=Math.abs(from[0]-to[0])*current.width;c.height=Math.abs(from[1]-to[1])*current.height;
        if(c.width>=20&&c.height>=20){
          c.getContext('2d').drawImage(current,-Math.min(from[0],to[0])*current.width,-Math.min(from[1],to[1])*current.height);
          current=c;
        }
      }
      from=null;draw();
    };
  };
  draw();
  el(root,'small','拖动裁剪，避开隐私信息。只会使用当前可见区域。');
  button(root,'还原',()=>{current=original;draw();});
  button(root,'使用这张图',()=>accept(current.toDataURL('image/jpeg',.9)),'studio-primary');
}
function captureControls(parent,accept){
  const row=el(parent,'div',null,'studio-line');
  const preview=el(parent,'div');
  if(navigator.mediaDevices?.getDisplayMedia)button(row,'截取画面',async()=>{
    const image=await capture();
    if(parent.isConnected)reviewShot(preview,image,accept);
  });
  const file=el(row,'input');
  file.type='file';file.accept='image/png,image/jpeg,image/webp';file.hidden=true;
  button(row,'选择截图',()=>file.click());
  file.onchange=async()=>{
    const f=file.files[0];if(!f)return;
    try{
      if(f.size>8*1024*1024||!/^image\/(jpeg|webp|png)$/.test(f.type))throw Error('请选择 8 MiB 内的 PNG、JPEG 或 WebP');
      const image=await createImageBitmap(f);
      const c=document.createElement('canvas'),ratio=Math.min(1,1800/Math.max(image.width,image.height));
      c.width=image.width*ratio;c.height=image.height*ratio;
      c.getContext('2d').drawImage(image,0,0,c.width,c.height);image.close();
      reviewShot(preview,c,accept);
    }catch(e){preview.textContent=e.message;}
    file.value='';
  };
}

export function requestShot(question,settings,signal){
  const host=new URL(settings.baseUrl,location.href).host;
  const {d,main}=dialog('让助手看一眼');
  el(main,'p',question);
  el(main,'small','只取一帧，随即停止共享。确认使用后，裁剪图会发给当前模型 '+settings.model+'（'+host+'），主对话只收到看图结论。');
  return new Promise(resolve=>{
    const abort=()=>d.close();
    d.addEventListener('close',()=>{signal?.removeEventListener('abort',abort);resolve(null);});
    signal?.addEventListener('abort',abort,{once:true});
    captureControls(main,data=>{resolve(data);d.close();});
    if(signal?.aborted)abort();
  });
}

export function openBrowser({attach,paste}){
  const {d,main}=dialog('看网页');
  const move=navigatorSession();
  el(main,'small','网页只读取公开内容。登录页或动态图表可截取一帧，裁剪后放进输入框，由你决定是否发送。');
  captureControls(main,async data=>{await attach(data);d.close();});
  el(main,'h3','浏览公开页面');
  if(!quotaHeaders().Authorization){login(main);return;}
  const bar=el(main,'div',null,'studio-line');
  const url=el(bar,'input');url.type='url';url.placeholder='https://…';url.setAttribute('aria-label','网页地址');
  const body=el(main,'div',null,'studio-reader');
  const ctrl=new AbortController();
  d.addEventListener('close',()=>ctrl.abort());
  let revision=0;
  async function go(args){
    const id=++revision;
    const page=await move(args,null,ctrl.signal);
    if(id!==revision||!d.open)return;
    url.value=page.url;body.replaceChildren();
    el(body,'h3',page.title);
    const orig=el(body,'a','打开原页 ↗');orig.href=page.url;orig.target='_blank';orig.rel='noreferrer noopener';
    button(body,'摘入对话',()=>{d.close();paste(page.url+'\n'+page.text.slice(0,6000)+(page.truncated||page.text.length>6000?'\n[节选]':''));});
    if(page.search){
      const row=el(body,'div',null,'studio-line');
      const q=el(row,'input');q.placeholder='在这个网站搜索';
      button(row,'搜索',()=>go({action:'search',query:q.value}));
    }
    if(page.links.length){
      const list=el(body,'details');el(list,'summary','页面链接 · '+page.links.length);
      for(const item of page.links){
        const b=button(list,item.label+'  ·  '+new URL(item.href).hostname,()=>go({action:'click',index:item.index}));
        b.title=item.href;
      }
    }
    el(body,'div',page.text,'studio-result');
    if(page.truncated)el(body,'small','仅展示静态内容节选');
  }
  const open=button(bar,'打开',()=>go({action:'open',url:url.value}),'studio-primary');
  url.onkeydown=e=>{if(e.key==='Enter')open.click();};
  button(bar,'后退',()=>go({action:'back'}));
}
