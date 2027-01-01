import {credential} from './credential.mjs';
import WebSocket from 'ws';
import {setTimeout as delay} from 'node:timers/promises';
import {interact} from './page.mjs';

const forbidden=/login|sign.?in|logout|sign.?out|reset|oauth|register|token|secret|password|private|session|checkout|payment|purchase|delete|unsubscribe|confirm|callback|account|upload|apikey|webhook|captcha|billing|admin/i;
export function publicUrl(raw,initial=false){
  try{
    const u=new URL(raw);
    if(u.protocol!=='https:'||u.port||u.username||u.password||u.href.length>1800||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname)||/\.(?:local|internal|localdomain|lan|home|invalid|test|onion|localhost)$/i.test(u.hostname)||
      forbidden.test(decodeURIComponent(u.pathname+u.search+u.hash))||
      initial&&(u.search||u.hash||!/^[a-z0-9._/-]{1,220}$/i.test(u.pathname)||/\d{7}|[a-z0-9]{25}/i.test(u.pathname)))return;
    return u;
  }catch{}
}
export function validate(a){
  if(!a||typeof a.action!=='string'||Object.keys(a).some(k=>!['action','value','ref','dy','url','id'].includes(k)))return false;
  if(a.action==='open')return typeof a.url==='string'&&!!publicUrl(a.url,true);
  if(['close','back','wait','read'].includes(a.action))return true;
  if(a.action==='scroll')return Number.isInteger(a.dy)&&Math.abs(a.dy)<=1400;
  if(typeof a.ref!=='string'||!/^\d{1,2}-\d{1,2}$/.test(a.ref))return false;
  if(a.action==='select')return typeof a.value==='string'&&a.value.length>0&&a.value.length<=110&&!/[\x00-\x1f]/.test(a.value);
  if(a.action==='fill')return typeof a.value==='string'&&/^[\p{L}\p{N} .,，。()（）%°+_-]{1,64}$/u.test(a.value)&&!/\d{7}|[a-z0-9]{24}/i.test(a.value);
  return ['click','enter'].includes(a.action);
}

// Common CDN set does not include multi-tenant static distributions.
// Only Fetch's asset branch may reach these hosts, never navigation or data.
const assetDomains=['*.cloudfront.net','*.jsdelivr.net','*.alicdn.com','*.hdslb.com','*.aixifan.com','*.acfun.cn'];
export async function connect(host){
  const endpoint='https://api.cloudflare.com/client/v4/accounts/'+process.env.CLOUDFLARE_ACCOUNT_ID+'/browser-run/devtools/browser';
  const headers={Authorization:'Bearer '+await credential()};
  const r=await fetch(endpoint+'?keep_alive=45000',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({guardrails:{allowedDomains:[host,...assetDomains],allowedDomainSets:['common-cdns']}}),redirect:'error',signal:AbortSignal.timeout(9000)});
  if(!r.ok)throw Error('provider '+r.status);
  const {sessionId}=await r.json();
  if(!/^[\w-]{8,90}$/.test(sessionId))throw Error('provider');
  return new WebSocket(endpoint.replace('https:','wss:')+'/'+sessionId,{headers,maxPayload:1500000,handshakeTimeout:7000,perMessageDeflate:false});
}

export async function controller(ws,origin){
  const pending=new Map();
  let sequence=0,sessionId,revision=0,blocked=0,requests=0,closed=false,mainFrame;
  function close(){
    if(closed)return;
    closed=true;
    for(const {reject} of pending.values())reject(Error('closed'));
    pending.clear();
    if(ws.readyState===1){
      ws.send(JSON.stringify({id:++sequence,method:'Browser.close'}));
      ws.close();
    }else ws.terminate();
  }
  ws.on('error',close).on('close',close);
  function send(method,params={}){
    return new Promise((resolve,reject)=>{
      if(closed||pending.size>=80)return reject(Error('busy'));
      const id=++sequence;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('timeout'));},8000);
      pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
      ws.send(JSON.stringify({id,method,params,sessionId}));
    });
  }
  ws.on('message',raw=>{
    try{
      const {id,result,error,method,params:p}=JSON.parse(raw);
      if(id){
        const call=pending.get(id);pending.delete(id);
        if(error)call?.reject(Error('protocol'));else call?.resolve(result);
      }else if(method==='Fetch.requestPaused'){
        if(p.responseStatusCode){
          const responseHeaders=[...p.responseHeaders,{name:'Content-Security-Policy',value:"sandbox allow-scripts allow-same-origin allow-forms; worker-src 'none'; frame-src 'none'; object-src 'none'; connect-src 'self'; form-action 'self'; base-uri 'self'"}];
          send('Fetch.continueResponse',{requestId:p.requestId,responseCode:p.responseStatusCode,responseHeaders}).catch(close);
          return;
        }
        const u=publicUrl(p.request.url);
        const safe=u&&p.request.method==='GET'&&++requests<=220&&
          (p.resourceType==='Document'?p.frameId===mainFrame&&u.origin===origin:
          ['Script','Stylesheet','Image','Font','XHR','Fetch','Manifest'].includes(p.resourceType)&&
          (u.origin===origin||['Script','Stylesheet','Image','Font'].includes(p.resourceType)));
        if(!safe)blocked++;
        if(requests>245)return close();
        send(safe?'Fetch.continueRequest':'Fetch.failRequest',safe?{requestId:p.requestId}:{requestId:p.requestId,errorReason:'BlockedByClient'}).catch(close);
      }else if(method==='Page.javascriptDialogOpening')send('Page.handleJavaScriptDialog',{accept:false}).catch(close);
      else if(method==='Page.windowOpen')close();
    }catch{close()}
  });
  try{
    await new Promise((resolve,reject)=>ws.once('open',resolve).once('error',reject).once('close',reject));
    await send('Browser.setDownloadBehavior',{behavior:'deny'});
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});
    sessionId=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
    await send('Page.enable');
    mainFrame=(await send('Page.getFrameTree')).frameTree.frame.id;
    await send('Network.enable',{maxTotalBufferSize:100000,maxResourceBufferSize:10000});
    await send('Network.setBypassServiceWorker',{bypass:true});
    await send('Network.setBlockedURLs',{urls:['ws://*','wss://*','http://*','file://*']});
    await send('Emulation.setDeviceMetricsOverride',{width:1200,height:800,deviceScaleFactor:1,mobile:false});
    await send('Fetch.enable',{patterns:[{urlPattern:'*'},{urlPattern:'*',resourceType:'Document',requestStage:'Response'}]});
    async function run(action){
      const {executionContextId}=await send('Page.createIsolatedWorld',{frameId:mainFrame,worldName:'qai'});
      const res=await send('Runtime.evaluate',{contextId:executionContextId,expression:'('+interact.toString()+')('+JSON.stringify(action)+')',returnByValue:true,timeout:1500});
      if(res.exceptionDetails)throw Error('page');
      return res.result.value;
    }
    async function step(a){
      if(!validate(a)||closed||revision>=16)throw Error('invalid');
      let status;
      if(a.action==='open'){
        if(new URL(a.url).origin!==origin||revision)throw Error('origin');
        if((await send('Page.navigate',{url:a.url})).errorText)throw Error('navigation');
      }else if(a.action==='back'){
        const {entries,currentIndex}=await send('Page.getNavigationHistory');
        const prev=entries[currentIndex-1];
        if(prev&&publicUrl(prev.url)?.origin===origin)await send('Page.navigateToHistoryEntry',{entryId:prev.id});
        else status='没有上一页';
      }else if(!['read','wait'].includes(a.action)){
        // Only pass the fixed protocol to the isolated world.
        status=await run({action:a.action,ref:a.ref,value:a.value,dy:a.dy}).catch(()=>'页面已切换，检查新状态');
      }
      const rev=String(++revision);
      await delay(a.action==='open'?1250:a.action==='wait'?1600:450);
      const attempts=a.action==='open'?10:4;
      for(let i=0;i<attempts;i++){
        try{
          const state=await run({action:'inspect',rev});
          if((!state.text&&!state.controls.length&&i<attempts-1)||publicUrl(state.url)?.origin!==origin)throw Error('origin');
          const {data}=await send('Page.captureScreenshot',{format:'jpeg',quality:72,fromSurface:true});
          if(data.length<500000&&await run({action:'verify'})===true)
            return {...state,status,rev,blocked,image:'data:image/jpeg;base64,'+data};
        }catch(e){if(closed)throw Error('disconnected');if(i===attempts-1)throw e}
        await delay(350);
      }
      throw Error('unstable');
    }
    return {step,close};
  }catch(e){close();throw e}
}
