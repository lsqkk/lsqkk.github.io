// Runs only inside an opaque-origin frame. No page source or model output goes into the host DOM.
function exercise() {
  const errors=[];
  window.addEventListener('error',e=>{if(errors.length<5)errors.push(String(e.message).slice(0,200));});
  document.addEventListener('submit',e=>e.preventDefault(),true);
  document.addEventListener('click',e=>{if(e.target.closest?.('a'))e.preventDefault();},true);
  window.addEventListener('message',async event=>{
    if(event.source!==parent||event.data?.type!=='exercise')return;
    const steps=[];
    const sleep=()=>new Promise(resolve=>setTimeout(resolve,120));
    const observe=()=>({
      width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth+1,
      text:document.body.innerText.slice(0,900),
      controls:[...document.querySelectorAll('input,button,textarea,select,[role=button]')].slice(0,25)
        .map(el=>[el.localName,el.id,(el.innerText||el.placeholder||el.getAttribute('aria-label')||'').slice(0,50)])
    });
    await sleep();
    const initial=observe();
    for(const step of event.data.steps){
      try{
        const target=document.querySelector(step.selector);
        if(!target||target.disabled||!target.getClientRects().length)throw Error('元素不存在、隐藏或不可操作');
        if(step.op==='click'){
          if(!target.matches('button,[role=button],input[type=checkbox],input[type=radio],summary'))throw Error('仅支持普通按钮、选项和展开项');
          target.click();
        }else if(step.op==='fill'){
          if(!target.matches('textarea,select,input:not([type]),input[type=text],input[type=search],input[type=number],input[type=range]'))throw Error('不支持此输入类型');
          target.value=step.value;
          for(const name of ['input','change'])target.dispatchEvent(new Event(name,{bubbles:true}));
        }else if(step.op==='expect'){
          if(!step.value||!target.innerText.includes(step.value))throw Error('没有出现预期文字');
        }else throw Error('未知动作');
        await sleep();
        steps.push({ok:true,text:target.innerText.slice(0,140)});
      }catch(e){steps.push({ok:false,error:String(e.message).slice(0,140)});break;}
    }
    const final=observe();
    const copy=document.documentElement.cloneNode(true);
    copy.querySelectorAll('script,iframe,object,embed,base,meta,link').forEach(n=>n.remove());
    const inputs=document.querySelectorAll('input');
    copy.querySelectorAll('input').forEach((node,i)=>{
      node.removeAttribute('value');
      if(['text','number','search','range'].includes(inputs[i].type))node.setAttribute('value',inputs[i].value.slice(0,240));
    });
    const html=copy.outerHTML;
    parent.postMessage({type:'trial-result',steps,initial,final,errors,html:html.length<=120000?html:''},'*');
  },{once:true});
}

export async function trial(code,steps,width,signal){
  if(!code||code.length>80000||!Array.isArray(steps)||steps.length>8||
    steps.some(s=>!s||typeof s.selector!=='string'||s.selector.length>120||String(s.value||'').length>240))throw Error('最多 8 个动作，页面不超过 8 万字符');
  signal?.throwIfAborted();
  const frame=document.createElement('iframe');
  frame.sandbox='allow-scripts';
  frame.referrerPolicy='no-referrer';
  frame.style.cssText='position:fixed;top:0;left:-3000px;pointer-events:none;border:0;height:780px';
  frame.style.width=width===1024?'1024px':'375px';
  frame.setAttribute('aria-hidden','true');
  frame.srcdoc='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'; frame-src \'none\'; worker-src \'none\'"><script>('+exercise.toString()+')()</script>'+code;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(stop,5200);
    function finish(){
      clearTimeout(timeout);window.removeEventListener('message',receive);signal?.removeEventListener('abort',stop);frame.remove();
    }
    function stop(){finish();reject(Error('试用已停止或超时'));}
    function receive(event){
      if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.type!=='trial-result')return;
      finish();
      try{
        const value=JSON.stringify(event.data);
        if(value.length>160000||typeof event.data.html!=='string'||!Array.isArray(event.data.steps)||!Array.isArray(event.data.errors))throw Error();
        resolve(JSON.parse(value));
      }catch{reject(Error('无效的试用结果'));}
    }
    window.addEventListener('message',receive);
    signal?.addEventListener('abort',stop,{once:true});
    frame.onload=()=>frame.contentWindow.postMessage({type:'exercise',steps},'*');
    document.body.append(frame);
  });
}
