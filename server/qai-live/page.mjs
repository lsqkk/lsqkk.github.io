// Serialized into an isolated Chromium world. No model-provided JS or selectors.
export function interact(command) {
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim().slice(0,110);
  const unsafe=/password|passcode|log.?in|sign.?in|register|auth|checkout|payment|subscribe|delete|purchase|order now|buy now|upload|download|send|publish|donate|accept all|登录|注册|授权|验证码|密码|提交|付款|支付|购买|下单|删除|下载|上传|发布|同意|发送|订阅|手机号码|邮箱/i;
  const describe=n=>{
    if(!n?.isConnected||n.matches(':disabled,[aria-disabled=true]')||n.closest('[inert],[contenteditable=true],[aria-hidden=true]')||
      !n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return;
    const r=n.getBoundingClientRect();
    const x=Math.floor((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2);
    const y=Math.floor((Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2);
    if(x<0||y<0||x>=innerWidth||y>=innerHeight||!n.contains(document.elementFromPoint(x,y)))return;
    const tag=n.localName;
    const type=tag==='input'?n.type:tag;
    const label=clean(n.getAttribute('aria-label')||n.labels?.[0]?.innerText||n.placeholder||(tag==='select'?n.name:n.innerText)||n.title||n.querySelector('img')?.alt||n.name||n.id);
    const form=n.form;
    if(unsafe.test([label,n.name,n.autocomplete,n.id,n.href,form?.action].join(' '))||
      form?.querySelector('input[type=password],input[type=file]')||form&&form.method!=='get'||
      n.hasAttribute('download')||n.hasAttribute('formaction')||n.hasAttribute('formmethod'))return;
    if(tag==='input'&&!['text','search','number','range','checkbox','radio','button','submit'].includes(type))return;
    if(n.href&&new URL(n.href,location.href).origin!==location.origin)return;
    const editable=['text','search','number','range'].includes(type)&&!n.readOnly;
    return {type,label,x,y,editable:editable||undefined,value:editable||type==='select'?clean(n.value):undefined,
      checked:['checkbox','radio'].includes(type)?n.checked:undefined,
      selected:type==='select'?clean(n.selectedOptions[0]?.text):n.getAttribute('aria-selected')??n.getAttribute('aria-pressed')??n.getAttribute('aria-expanded')??undefined,
      options:type==='select'?[...n.options].slice(0,60).map(o=>clean(o.text)):undefined};
  };
  const state=globalThis.__qai;
  if(command.action==='inspect'){
    const entries=[];
    const controls=[];
    for(const n of document.querySelectorAll('a[href],button,input,select,summary,[role=button],[role=tab],[role=option],[role=checkbox],[role=combobox],[tabindex="0"]')){
      const d=describe(n);
      if(!d)continue;
      entries.push({n,d,href:n.href});
      controls.push({ref:command.rev+'-'+entries.length,...d});
      if(entries.length>=65)break;
    }
    globalThis.__qai={entries,url:location.href,rev:command.rev,scrollY,scrollX};
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    const range=new Range();
    let text='',nearby='',i=0;
    const focus=state?.focus?.isConnected?state.focus.getBoundingClientRect():null;
    for(let node;(node=walker.nextNode())&&i++<15000&&text.length<4600;){
      if(!node.textContent.trim()||!node.parentElement.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
      range.selectNodeContents(node);
      const r=range.getBoundingClientRect();
      if(r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&r.right>0&&r.width){
        const line=node.textContent.trim().slice(0,600)+'\n';
        if(focus&&r.top>=focus.top-32&&r.top<=focus.bottom+290&&r.right>focus.left&&r.left<focus.right+350&&nearby.length<850)nearby+=line;
        text+=line;
      }
    }
    return {url:location.href,title:clean(document.title),nearby:nearby||undefined,text,controls,scrollY,more:document.documentElement.scrollHeight>innerHeight+scrollY+2};
  }
  if(command.action==='verify'&&(!state||state.url!==location.href))return false;
  if(!state||state.url!==location.href)return '页面已变化，未操作';
  if(command.action==='verify')return state.scrollY===scrollY&&state.scrollX===scrollX&&state.entries.every(({n,d,href})=>n.href===href&&JSON.stringify(describe(n))===JSON.stringify(d));
  if(command.action==='scroll'){window.scrollBy({top:command.dy,behavior:'instant'});return '已滚动';}
  const [rev,num]=command.ref.split('-');
  const item=state.entries[Number(num)-1];
  if(!item||rev!==state.rev||item.href!==item.n.href||JSON.stringify(describe(item.n))!==JSON.stringify(item.d))return '控件已变化，未操作';
  const {n,d}=item;
  state.focus=n;
  if(command.action==='click'&&!d.editable&&d.type!=='select'){
    if(n.target)n.target='_self';
    n.click();
  }else if(command.action==='fill'&&d.editable){
    if(d.y>innerHeight*.66)n.scrollIntoView({block:'center',behavior:'instant'});
    n.focus();
    n.value=command.value;
    n.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:command.value}));
    n.dispatchEvent(new Event('change',{bubbles:true}));
    n.dispatchEvent(new KeyboardEvent('keyup',{key:command.value.slice(-1),bubbles:true}));
  }else if(command.action==='select'&&d.type==='select'){
    const matches=[...n.options].slice(0,60).filter(o=>!o.disabled&&clean(o.text)===command.value&&!unsafe.test(o.text));
    const option=matches.length===1&&matches[0];
    if(!option)return '没有这个选项，未操作';
    n.selectedIndex=option.index;
    for(const event of ['input','change'])n.dispatchEvent(new Event(event,{bubbles:true}));
  }else if(command.action==='enter'&&d.editable&&n===document.activeElement){
    if(n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}))&&n.form?.method==='get')n.form.requestSubmit();
  }else return '控件类型或焦点不符，未操作';
  return '已触发，请根据新画面确认结果';
}
