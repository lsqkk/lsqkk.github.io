import {quotaHeaders} from './quota-session.mjs';
const endpoint = '__API_BASE__' + '/api/resources?resourceRoute=qai-field';
async function relay(op, body) {
  const headers=quotaHeaders();
  if(!headers.Authorization) throw Error('请登录后使用现场实验');
  const res = await fetch(endpoint,{method:'POST',credentials:'omit',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({...body,op}),signal:AbortSignal.timeout(10000)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '连接失败');
  return data;
}

const b64 = data=>btoa(String.fromCharCode(...data));
const bytes = s=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0));
async function codec(secret) {
  const key = await crypto.subtle.importKey('raw',bytes(secret),'AES-GCM',false,['encrypt','decrypt']);
  return {
    async seal(obj) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = new TextEncoder().encode(JSON.stringify(obj));
      return b64(iv)+b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plain)));
    },
    async open(s) {
      const raw = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(s.slice(0,16))},key,bytes(s.slice(16)));
      return JSON.parse(new TextDecoder().decode(raw));
    },
  };
}

function el(parent,tag,text,cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  parent.append(node);
  return node;
}

function button(parent,text,fn) {
  const b = el(parent,'button',text,'qai-file-fmt-btn');
  b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try { await fn(); } catch(e) { el(parent,'p',e.message,'field-error'); }
    finally { b.disabled = false; }
  };
  return b;
}

const modes = {blind:'随机顺序盲测',sound:'声音对照',motion:'振动对照'};
function protocol(args) {
  if (!Object.hasOwn(modes,args.mode)) throw Error('未知实验类型');
  const options = args.options?.map(s=>String(s).trim());
  if (!args.question?.trim() || options?.length !== 2 || options.some(s=>!s || s.length>500) || options[0]===options[1])
    throw Error('请填写问题和两个不同的候选文本或测量场景（每项最多 500 字）');
  return {mode:args.mode,question:args.question.slice(0,240),options};
}

function graph(parent,values) {
  const canvas = el(parent,'canvas');
  canvas.width=480; canvas.height=84;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#5384ef';
  const peak=Math.max(...values,0.000001);
  values.forEach((v,i)=>ctx.fillRect(i*480/values.length,84,Math.max(1,480/values.length-2),-80*v/peak));
}

async function sample(mode,container) {
  let stream,audio,listener;
  const values=[];
  const meter=el(container,'progress');
  meter.max=40;
  try {
    let measure;
    if (mode === 'sound') {
      audio=new AudioContext();
      await audio.resume();
      stream=await navigator.mediaDevices.getUserMedia({audio:{autoGainControl:false,noiseSuppression:false,echoCancellation:false}});
      const fft=audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(fft);
      const buf=new Float32Array(fft.fftSize);
      measure=()=>{
        fft.getFloatTimeDomainData(buf);
        return Math.sqrt(buf.reduce((s,x)=>s+x*x,0)/buf.length);
      };
    } else {
      if (!window.DeviceMotionEvent) throw Error('设备不支持运动传感器，请用手机打开');
      if (DeviceMotionEvent.requestPermission && await DeviceMotionEvent.requestPermission() !== 'granted') throw Error('未获运动权限');
      let peak=null;
      listener=e=>{
        const a=e.acceleration;
        if (a && [a.x,a.y,a.z].every(Number.isFinite)) peak=Math.max(peak||0,Math.hypot(a.x,a.y,a.z));
      };
      window.addEventListener('devicemotion',listener);
      measure=()=>{ const x=peak; peak=null; return x; };
    }
    const start=performance.now();
    for (let i=1;i<=40;i++) {
      await new Promise(r=>setTimeout(r,100));
      if (document.hidden || performance.now()-start>6500) throw Error('采样中断，请保持前台');
      const v=measure();
      if (v!==null) values.push(+v.toFixed(7));
      meter.value=i;
    }
    if (values.length<30) throw Error('有效读数不足，请检查传感器权限或换设备');
    graph(container,values);
    return values;
  } finally {
    stream?.getTracks().forEach(t=>t.stop());
    if (audio) void audio.close();
    if (listener) window.removeEventListener('devicemotion',listener);
    meter.remove();
  }
}

const mean = v=>v.reduce((a,b)=>a+b,0)/v.length;
export function summarize(plan,answers) {
  if (plan.mode==='blind') {
    const votes=plan.options.map((_,i)=>answers.filter(a=>a.pick===i).length);
    const first=answers.filter(a=>a.first===a.pick).length;
    return {votes,first_position_votes:first,median_ms:answers.map(a=>a.ms).sort((a,b)=>a-b)[Math.floor(answers.length/2)],
      note:'无身份校验，允许不同浏览器重复参加，时长按页面展示至点击选择计算。'};
  }
  return {unit:plan.mode==='sound'?'数字振幅 RMS（非声压分贝）':'线性加速度峰值 m/s²，每约100ms取一次',
    paired_means:answers.map(a=>a.series.map(v=>+mean(v).toPrecision(5))),
    note:'只比较同一设备内两场景，非校准测量。'};
}

function validateAnswer(plan,a) {
  if (plan.mode==='blind') return [0,1].includes(a?.pick) && [0,1].includes(a.first) && Number.isInteger(a.ms) && a.ms>=0 && a.ms<=900000
    ? {pick:a.pick,first:a.first,ms:a.ms} : null;
  return Array.isArray(a?.series) && a.series.length===2 && a.series.every(v=>Array.isArray(v) && v.length>=30 && v.length<=40 &&
    v.every(n=>Number.isFinite(n)&&n>=0&&n<=10000)) ? {series:a.series} : null;
}

export async function joinField(root) {
  if(!quotaHeaders().Authorization){
    root.replaceChildren();
    el(root,'h2','登录后参加实验');
    el(root,'p','在新标签页登录后，回到这里继续。');
    const link=el(root,'a','登录博客账号');
    link.href='/login/';link.target='_blank';link.rel='noopener noreferrer';
    el(root,'button','已登录，继续').onclick=()=>location.reload();
    return;
  }
  const [id,secret] = location.hash.slice(1).split('.');
  const box=await codec(secret);
  const plan=protocol(await box.open((await relay('join',{id})).payload));
  const done='qai-submitted-'+id;
  root.replaceChildren();
  if (localStorage.getItem(done)) return el(root,'h2','此浏览器已提交');
  el(root,'small','Q-AI   /   '+modes[plan.mode]);
  el(root,'h1',plan.question);
  const response=el(root,'div');
  const submit=async answer=>{
    await relay('submit',{id,payload:await box.seal(answer)});
    localStorage.setItem(done,'1');
    root.replaceChildren();
    el(root,'h1','已送回工作区');
    el(root,'p','谢谢参与，可以关闭此页面了。');
  };
  if (plan.mode==='blind') {
    el(response,'p','顺序随机。选择后将发送选项、展示顺序和用时，供发起人及其模型分析。');
    button(response,'开始盲测',()=>{
      response.replaceChildren();
      const first=crypto.getRandomValues(new Uint8Array(1))[0]%2;
      const start=performance.now();
      let busy=false;
      for (const pick of [first,1-first]) button(response,plan.options[pick],async()=>{
        if (busy) return;
        busy=true;
        try { await submit({first,pick,ms:Math.round(performance.now()-start)}); }
        finally { busy=false; }
      });
    });
  } else {
    el(response,'p','同一设备，每组约 4 秒。仅在点击后测量，原始音频不保存、不上传。预览后自行决定是否发送两组数值给发起人及其模型。');
    const series=[];
    const next=i=>{
      el(response,'h3',(i+1)+' / '+plan.options[i]);
      const b=button(response,plan.mode==='sound'?'启用麦克风并采样':'启用运动传感器并采样',async()=>{
        series.push(await sample(plan.mode,response));
        b.remove();
        el(response,'p','均值 '+mean(series[i]).toPrecision(4)+(plan.mode==='sound'?' RMS':' m/s²')+' · 图形按各自峰值缩放');
        if (!i) next(1);
        else button(response,'提交两组读数',()=>submit({series}));
      });
    };
    next(0);
  }
}

export async function hostField(args,signal) {
  if(!quotaHeaders().Authorization)throw Error('请登录后发起实验，参与人也需要登录');
  const modal=el(document.body,'dialog',null,'field-dialog');
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  let room,timer,closed=false;
  const finish=value=>{
    if (closed) return;
    closed=true;
    clearTimeout(timer);
    modal.close();
    modal.remove();
    if (room) void relay('close',room).catch(()=>{});
    resolve(value);
  };
  if (signal?.aborted) {modal.remove(); return null;}
  modal.oncancel=()=>finish(null);
  signal?.addEventListener('abort',()=>finish(null),{once:true});
  const blind=args.mode==='blind';
  const header=el(modal,'header');
  el(header,'h2',blind?'请朋友盲选':args.mode==='motion'?'比较振动':'比较声音');
  button(header,'关闭',()=>finish(null));
  el(modal,'p',blind?'写一个问题，填入两个选项。把生成的二维码或链接发给朋友，每个人看到的顺序随机。你可以在这里看票数。':
    '填好两个位置，用同一台手机扫码，在每个位置测量约 4 秒。提交后在这里看对比。'+(args.mode==='sound'?'只比较相对强弱，不会上传录音。':'测量时把手机平放，避免手持晃动。'));
  el(modal,'label',blind?'想让大家选什么？':'想比较什么？').htmlFor='field-question';
  const question=el(modal,'textarea');
  question.value=args.question || '';
  question.id='field-question';question.rows=2;question.maxLength=240;
  question.ariaLabel='实验问题';
  const inputs=[0,1].map(i=>{
    el(modal,'label',(blind?'选项 ':'位置 ')+(i+1)).htmlFor='field-option-'+i;
    const input=el(modal,'textarea');
    input.id='field-option-'+i;input.rows=2;input.maxLength=500;
    input.ariaLabel='场景或候选 '+(i+1);
    input.value=args.options?.[i] || '';
    return input;
  });
  el(modal,'p','链接有效 15 分钟，最多接收 32 份结果。参与者需要登录，链接持有人登录后能看到上面三项，请勿填写隐私。','field-fine');
  const controls=el(modal,'footer');
  const create=button(controls,'生成二维码和链接',async()=>{
    if (!window.qaiQr) throw Error('二维码组件未加载，请刷新后重试');
    const plan=protocol({mode:args.mode,question:question.value,options:inputs.map(n=>n.value)});
    const secret=b64(crypto.getRandomValues(new Uint8Array(32)));
    const box=await codec(secret);
    room=await relay('create',{payload:await box.seal(plan)});
    if (closed) return relay('close',room);
    const url=location.origin+'/a/qai/field/#'+room.id+'.'+secret;
    modal.replaceChildren();
    el(modal,'p',blind?'请朋友扫码或打开链接。收齐后点“结束并使用数据”。':'用手机扫码，或在当前设备打开下方链接，按提示完成两次测量。');
    el(modal,'h2',plan.question);
    const qr=window.qaiQr(0,'M');
    qr.addData(url); qr.make();
    const image=el(modal,'img');
    image.alt='扫码参与'; image.src=qr.createDataURL(5,16);
    button(modal,'复制参与链接',()=>navigator.clipboard.writeText(url));
    const link=el(modal,'a','在本机参与 ↗');
    link.href=url; link.target='_blank'; link.rel='noreferrer';
    const status=el(modal,'p','等待扫码 · 最多 15 分钟');
    const board=el(modal,'div');
    const answers=[];
    const accept=button(modal,'结束并使用数据',()=>finish({plan,answers,summary:summarize(plan,answers)}));
    accept.disabled=true;
    button(modal,'放弃',()=>finish(null));
    let after=0;
    async function poll() {
      if (closed) return;
      if (Date.now()>=room.expires) {status.textContent='已到期，可使用收到的数据';return;}
      try {
        const data=await relay('poll',{...room,after});
        for (const payload of data.answers) {
          after++;
          try {
            const entry=validateAnswer(plan,await box.open(payload));
            if (entry) answers.push(entry);
          } catch {}
        }
        status.textContent=answers.length+' 份回传 · 剩余 '+Math.ceil((room.expires-Date.now())/60000)+' 分钟';
        if (answers.length) {
          accept.disabled=false;
          const summary=summarize(plan,answers);
          board.replaceChildren();
          if (summary.votes) {
            summary.votes.forEach((v,i)=>{
              el(board,'div',plan.options[i].slice(0,48)+' · '+v+' 票');
              const bar=el(board,'progress'); bar.max=answers.length; bar.value=v;
            });
            el(board,'p','首位获选 '+summary.first_position_votes+' 次 · 选择用时中位数 '+summary.median_ms+' ms');
          } else {
            el(board,'p',summary.unit);
            for (const pair of summary.paired_means) el(board,'div',pair.join(' → '));
            graph(board,answers.at(-1).series.flat());
          }
        }
      } catch {status.textContent='暂时离线，正在重连…';}
      if (!closed) timer=setTimeout(poll,2400);
    }
    void poll();
  });
  create.classList.add('field-primary');
  modal.showModal();
  return promise;
}
