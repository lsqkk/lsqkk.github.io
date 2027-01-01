import {quotaHeaders} from './quota-session.mjs';
import {el,dialog} from './qai-team.mjs';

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
  const main=doc.querySelector('main,article,[role=main]');
  for(const anchor of new Set([...(main?.querySelectorAll('a[href]')||[]),...doc.querySelectorAll('a[href]')])){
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
  // Keep headers, units and prices separated instead of merging adjacent cells.
  doc.querySelectorAll('td,th').forEach(cell=>cell.append(' | '));
  const body=main||doc;
  body.querySelectorAll('p,div,li,h1,h2,h3,h4,section,br,tr').forEach(n=>n.append('\n'));
  const text=body.textContent.replace(/[ \t]+/g,' ').replace(/ *\n[ \n]*/g,'\n').trim();

  return {url,title,text,links,search};
}

export const localView=location.origin==='http://127.0.0.1:4321'&&!!document.querySelector('meta[name="qai-local-preview"]');

export function navigatorSession({allowed=new Set(),onPage,visual=false,claim=()=>true}={}){
  let moves=0;
  const visited=new Map();
  let history=[],identity;
  return async function move(args,approve,signal){
    const headers=quotaHeaders();
    if(!localView&&!headers.Authorization)throw Error('请登录后使用网页操作');
    if(identity!==headers.Authorization){history=[];visited.clear();}
    identity=headers.Authorization;
    const page=history.at(-1);
    if(args.action==='back'){
      if(history.length<2)throw Error('已经是第一页');
      history.pop();return history.at(-1);
    }
    if(args.action==='read'&&page){if(args.save_screenshot||args.vision_question)await page.capture();return page;}
    let url;
    if(args.action==='open')url=publicLink(args.url);
    if(args.action==='click'){
      if(Number.isInteger(args.index))url=page?.links.find(x=>x.index===args.index)?.href;
      else{
        if(page)await page.capture();
        const view=page?.views?.find(v=>v.width===(args.width||390));
        const target=view?.targets?.find(t=>args.x>=t.x&&args.x<t.x+t.w&&args.y>=t.y&&args.y<t.y+t.h);
        url=target&&publicLink(target.href);
      }
    }
    if(args.action==='search'&&page?.search&&args.query?.trim()){
      const u=new URL(page.search.href);
      u.searchParams.set(page.search.key,args.query.trim().slice(0,180));url=publicLink(u.href);
    }
    if(!url)throw Error('该操作不可用，请核对网页地址、链接编号或搜索框');
    const u=new URL(url);
    const simple=!u.search&&u.pathname.length<=240&&!/(logout|delete|unsubscribe|signout|confirm|reset|private|account|checkout|payment|callback|oauth)/i.test(u.pathname);
    const publicSearch=args.action==='search'&&page?.search&&u.origin===new URL(page.url).origin&&
      u.searchParams.size===1&&/^[\p{L}\p{N} .+-]{1,60}$/u.test(args.query)&&!/[0-9]{7}|[A-Za-z0-9]{25}/.test(args.query);
    const autonomous=simple||publicSearch||allowed.has(url);
    if(!/^[a-z0-9.-]+$/i.test(u.hostname)||!u.hostname.includes('.')||/^(?:[0-9.]+)$|\.(?:local|internal|home|test|invalid|onion|lan|localhost)$/i.test(u.hostname))
      throw Error('仅支持公开 HTTPS 域名');
    if(visited.has(url)){
      const cached=visited.get(url);
      if(args.save_screenshot||args.vision_question)await cached.capture();
      if(cached!==page)history=[...history.slice(-7),cached];
      return cached;
    }
    if(++moves>6)throw Error('本轮页面访问已达上限');
    if(approve&&!autonomous&&!(await approve({action:'访问公开网页 · '+new URL(url).hostname,preview:'仅公开 GET，不携带网页登录状态。请检查网址及参数。\n'+url}))?.approved)throw Error('用户取消访问，请勿重试');
    if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
    async function load(url,kind){
      if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
      const timeout=AbortSignal.timeout(kind==='page'?15000:4000);
      const opts={credentials:'omit',redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout};
      const res=localView?await fetch('/__qai/view',{...opts,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url,kind})})
        :await fetch(base+'/api/resources?'+new URLSearchParams({resourceRoute:'qai-fetch',url,visual:kind}),{...opts,headers});
      const data=await res.json();
      if(!res.ok)throw Error(data.error||'读取失败');
      if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
      return data;
    }
    const data=await load(url,'page');
    const final=publicLink(data.url||url);
    if(!final||typeof data.content!=='string')throw Error('页面地址或格式无效');
    const markup=!data.type||/html/i.test(data.type);
    const next=markup?readPage(data.content,final):{url:final,title:new URL(final).hostname,text:data.content,links:[]};
    next.truncated=!!data.truncated;
    let rendering;
    next.capture=()=>rendering??=import('./qai-visual.mjs').then(async m=>{
      if(!markup)throw Error('仅对网页生成首屏');
      if(!claim())throw Error('预览已达上限');
      let out;
      try{out=await m.capture(data.content,final,load,signal)}catch{signal?.throwIfAborted()}
      if(!out)throw Error('缺少首屏');
      return out;
    }).then(out=>{
      if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
      Object.assign(next,out);
    }).catch(e=>{signal?.throwIfAborted();next.captureError='无法生成有效静态首屏，页面可能依赖脚本或浏览器不支持绘制'});
    if(markup&&(visual||args.save_screenshot||args.vision_question))await next.capture();
    if(quotaHeaders().Authorization!==headers.Authorization)throw Error('账号已切换');
    if(!next.views?.length&&!next.text&&!next.links.length)throw Error('没有可读内容。该网页可能依赖脚本。');
    visited.set(url,next);visited.set(final,next);
    history=[...history.slice(-7),next];
    onPage?.(next);
    return next;
  };
}

export function gallery(root,page){
  if(!page.views?.length)return;
  const strip=el(root,'div',null,'web-views');
  if(page.views.length===1)strip.style.display='block';
  for(const view of page.views){
    const box=el(strip,'figure');
    const img=el(box,'img');
    img.src=view.image;img.alt=page.title+' · '+view.width+'px';
    img.tabIndex=0;
    img.onclick=()=>{
      const {main}=dialog(img.alt);
      const full=el(main,'img');full.src=img.src;full.style.maxWidth='100%';
      const link=el(main,'a','下载原图');link.href=img.src;link.download=view.width+'.jpg';
    };
    img.onkeydown=e=>{if(e.key==='Enter')img.click();};
    const excess=view.scrollWidth-view.width;
    const caption=el(box,'figcaption',view.width+' px'+(excess>1?' · 横向超出 '+excess+' px':''));
    const download=el(caption,'a','下载');
    download.download=view.width+'.jpg';download.href=view.image;download.style.marginLeft='10px';
  }
  el(root,'small',(page.trial?'本机交互测试 · 操作后静态预览':page.views[0].static?'静态首屏 · 未运行网页脚本':'动态网页 · ' + (page.title||""))+(page.skipped?' · 部分资源未加载':''));
}

export function pageLog(anchor,page,who){
  const row=document.createElement('details');row.className='crew-step';
  el(row,'summary',who+' · '+page.title);
  gallery(row,page);
  const a=el(row,'a',page.url);a.href=page.url;a.target='_blank';a.rel='noopener noreferrer';
  anchor.before(row);
}

const endpoint=base+'/api/qai-browser';
export async function hasLive(signal){
  const headers=quotaHeaders();
  if(!headers.Authorization)return false;
  try{
    const r=await fetch(endpoint,{headers,credentials:'omit',redirect:'error',cache:'no-store',
      signal:AbortSignal.any([signal,AbortSignal.timeout(2600)])});
    return r.ok&&(await r.json()).available===true;
  }catch{return false}
}

export function sessions({seeds,signal,anchor,workspace,approve,vision,showPage,live=false,visual=false}){
  let saved=0;const displayed=new Set();
  let images=0;
  const allowed=new Set(seeds.map(x=>publicLink(x)).filter(Boolean));
  let captures=0;
  const make=(who,worker=false)=>{
    const move=navigatorSession({allowed,visual:!live&&visual&&!worker,
      claim:()=>++captures<=3,onPage:p=>pageLog(anchor,p,who)});
    const failures=new Map();
    return async args=>{
      const target=args.action==='open'&&publicLink(args.url);
      const host=target&&new URL(target).hostname;
      if(host&&failures.get(host)>=2)throw Error('此域名连续失败，请使用其他来源并说明缺口');
      if(worker&&!visual)args={...args,vision_question:undefined,save_screenshot:false};
      const page=await move(args,worker?async()=>({approved:false}):approve,signal).catch(e=>{if(host)failures.set(host,(failures.get(host)||0)+1);throw e;});
      if(host)failures.delete(host);
      if(args.save_screenshot||args.vision_question)await page.capture();
      const repeated=displayed.has(page.url);
      if(page.views?.length&&!repeated){
        displayed.add(page.url);
        if((visual||args.save_screenshot)&&saved<3){
          saved++;
          page.captures=showPage?.(page);
        }
      }else if(args.save_screenshot&&page.views?.length&&!page.captures&&saved<3){
        saved++;
        page.captures=showPage?.(page);
      }
      const keyword=typeof args.find==='string'?args.find.trim().slice(0,80):'';
      const offset=Math.max(0,Math.floor(args.offset)||0);
      const found=keyword?page.text.toLowerCase().indexOf(keyword.toLowerCase(),offset):-1;
      const start=found>=0?Math.max(0,found-450):offset,index=Math.max(0,Math.floor(args.link_offset)||0);
      const data={...(keyword?{match_offset:found,match_note:found<0?'当前已读取的文字未命中，不能推断网站未提供此项':undefined}:{}),screenshots:page.captures,render:page.views?.length?'浏览器已绘制静态首屏，未执行站点脚本，图片、字体和动态内容可能缺失。只有 observation 表示模型已看图。':page.captureError||'仅静态文本，需要首屏时 read(save_screenshot:true)',
        ...(repeated?{cached:'同轮复用，重复打开不会取得新内容'}:{}),url:page.url,title:page.title,search:!!page.search,links:page.links.slice(index,index+16),
        link_count:page.links.length,text:page.text.slice(start,start+6500),next_offset:start+6500<page.text.length?start+6500:null,
        truncated:page.truncated||start+6500<page.text.length,
        static_layout:page.views?.map(({image,targets,...info})=>({...info,targets:info.width===(args.width||390)?targets?.map(({href,...box})=>box):undefined})),skipped_resources:page.skipped};
      if(args.action!=='read')workspace?.record('ledger',{type:'fetch',url:page.url,title:page.title,at:Date.now(),truncated:data.truncated});
      if(args.vision_question&&!page.observation){
        const view=page.views?.find(v=>v.width===(args.width||390))||page.views?.[0];
        if(!view||images>=4)data.observation='截图不可用或已达本轮上限';
        else{
          images++;
          try{data.observation=await vision(String(args.vision_question).slice(0,400),view.image);}
          catch{signal.throwIfAborted();data.observation='当前模型看图失败，请根据布局和文字判断';}
        }
      }
      if(data.observation)page.observation=data.observation;
      else if(page.observation)data.observation=page.observation;
      if(page.captures?.length)data.delivery=('本条回复末尾自动展示静态首屏，务必注明非实时交互画面。')+(page.captures.every(c=>c.file_id)?'已保存到工作区。':'工作区未完整保存，可直接下载。')+'不要重复抓取本页。用户还有其他要求时继续完成。';
      return {result:{ok:true,data},detail:page.title};
    };
  };
  if(live){
    const headers={...quotaHeaders(),'Content-Type':'application/json'};
    let id,busy=false,closed=false,lastPage;
    make.deliver=()=>{if(visual&&lastPage&&!saved&&!signal.aborted&&headers.Authorization===quotaHeaders().Authorization)showPage(lastPage)};
    const request=(body,closing=false)=>fetch(endpoint,{method:'POST',headers,body:JSON.stringify(body),
      redirect:'error',credentials:'omit',keepalive:closing,
      signal:closing?AbortSignal.timeout(4000):AbortSignal.any([signal,AbortSignal.timeout(32000)])});
    make.dispose=()=>{
      closed=true;
      if(id)void request({action:'close',id},true).catch(()=>{});
      id=null;
    };
    signal.addEventListener('abort',make.dispose,{once:true});
    make.live=async ({action,url,ref,value,dy,save_screenshot,vision_question})=>{
      if(!headers.Authorization||headers.Authorization!==quotaHeaders().Authorization||closed)throw Error('动态会话已结束');
      if(busy||id&&action==='open'||!id&&action!=='open')throw Error('每轮一个动态页面。先 open，再依次操作当前画面。');
      busy=true;
      try{
        const r=await request({action,id,url,ref,value,dy});
        const {id:session,image,error,...data}=await r.json();
        if(!r.ok)throw Error(error||'动态操作失败');
        id=session;
        if(closed||headers.Authorization!==quotaHeaders().Authorization){make.dispose();throw Error('会话已切换')}
        const page={url:data.url,title:data.title||new URL(data.url).hostname,views:[{image,width:1200,height:800,static:false}]};
        lastPage=page;
        pageLog(anchor,page,'第 '+data.rev+' 步');
        if(save_screenshot&&saved<3){
          saved++;
          showPage(page);
          data.delivery='当前画面已展示，可直接下载。不要再写 Markdown 图片、文件编号或链接。';
        }
        if(vision_question&&images<4){
          images++;
          try{data.observation=await vision(String(vision_question).slice(0,400),image)}
          catch{signal.throwIfAborted();data.observation='当前模型无法读取图片，仅可依据控件和文本判断'}
        }
        return {result:{ok:true,data},detail:page.title+' · '+action};
      }finally{busy=false}
    };
  }
  make.allowResults=hits=>{
    for(const hit of hits){
      const url=publicLink(hit.url);
      if(url&&new URL(url).search&&/^(?:page|lang|id|v)=([a-zA-Z0-9._-]{1,32})$/.test(new URL(url).search.slice(1)))allowed.add(url);
    }
  };
  make.trial=async (code,steps,title,question)=>{
    const [{trial},{capture}]=await Promise.all([import('./qai-trial.mjs'),import('./qai-visual.mjs')]);
    const data={views:[]};
    for(const width of [1024,375]){
      const {html,...report}=await trial(code,steps,width,signal);
      const view={...report,width};
      if(html){
        try{
          const shot=await capture(html,'about:blank',null,signal,width);
          view.image=shot.views[0].image;
        }catch{signal?.throwIfAborted()}
      }
      data.views.push(view);
    }
    const failed=data.views.some(v=>v.final.overflow||v.errors.length||v.steps.some(s=>!s.ok));
    const row=document.createElement('details');row.className='crew-step';row.open=failed;
    el(row,'summary',title+' · '+(failed?'发现问题':'已试用')+' · '+steps.length+' 步');
    gallery(row,{title,views:data.views.filter(v=>v.image),trial:true});anchor.before(row);
    const results=data.views.map(({image,...view})=>view);
    if(question&&images<4&&data.views.at(-1).image){
      images++;
      const view=data.views.find(v=>v.width===375);
      try{results.at(-1).observation=await vision(String(question).slice(0,400),view.image);}
      catch{signal.throwIfAborted();results.at(-1).observation='当前模型看图失败';}
    }
    return {results,failed};
  };
  return make;
}
