// A read-only capture of the server-rendered document. No source HTML is
// inserted into the application or used as srcdoc. The sandbox starts empty.
const tags=new Set('main article section aside nav header footer address div p b i strong em u del small code pre blockquote br hr span h1 h2 h3 h4 h5 h6 ul ol li dl dt dd figure figcaption picture img button label form a details summary table thead tbody tfoot tr th td sup sub time mark kbd'.split(' '));
const drop=new Set('script link base style title meta template noscript iframe frame embed object audio video svg math canvas textarea select'.split(' '));
const attrs=['class','id','style','role','lang','dir','width','height','alt','hidden','colspan','rowspan','open','aria-hidden','aria-label'];
const shell='<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;"><body></body>';
function safeAsset(value,base){
  if(!value)return;
  try{
    const u=new URL(value,base);
    if(u.protocol!=='https:'||u.username||u.password||u.port||u.href.length>1500||/logout|private|delete|payment|callback|session|auth|secret|signature|token|api.?key/i.test(u.href))return;
    return u.href;
  }catch{}
}
function build(root,doc,base,pictures,trial){
  let count=0;
  function copy(source,dest,depth){
    if(depth>64||++count>6000)return;
    if(source.nodeType===3){dest.append(doc.createTextNode(source.data));return}
    const name=source.localName;
    if(!name||drop.has(name)||source.namespaceURI!=='http://www.w3.org/1999/xhtml')return;
    const node=doc.createElement(name==='input'?(trial?'input':'span'):tags.has(name)?name:'div');
    for(const key of attrs)if(source.hasAttribute(key))node.setAttribute(key,source.getAttribute(key));
    if(name==='input'&&trial){
      node.value=source.getAttribute('value')||'';
      node.defaultValue=node.value;
      node.placeholder=source.getAttribute('placeholder')||'';
    }else if(name==='input')node.textContent=source.getAttribute('placeholder')||'';
    if(name==='a'){
      const href=safeAsset(source.getAttribute('href'),base);
      if(href)node.dataset.destination=href;
    }
    if(name==='img'){
      const image=pictures.get(safeAsset(source.getAttribute('src'),base));
      if(image)node.src=image;else if(!node.alt)node.hidden=true;
    }
    dest.append(node);
    for(const n of source.childNodes)copy(n,node,depth+1);
  }
  for(const n of root.childNodes)copy(n,doc.body,0);
  return count>6000;
}
async function raster(doc,width,height,trial){
  const xml=new XMLSerializer().serializeToString(doc.documentElement);
  if(xml.length>4000000)throw Error('画面过大');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'"><foreignObject width="100%" height="100%">'+xml+'</foreignObject></svg>';
  const image=new Image();
  image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
  await image.decode();
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);
  ctx.drawImage(image,0,0);
  if(!trial)checkPixels(ctx,width,height);
  return canvas.toDataURL('image/jpeg',0.84);
}
function checkPixels(ctx,width,height){
  const pixels=ctx.getImageData(0,0,width,height).data;
  let changes=0;const bands=new Set();
  for(let i=16;i<pixels.length;i+=16)if(Math.abs(pixels[i]-pixels[i-4])+Math.abs(pixels[i+1]-pixels[i-3])+Math.abs(pixels[i+2]-pixels[i-2])>45){changes++;bands.add(Math.floor(i/(4*width*50)))}
  if(changes<80||bands.size<4||Math.max(...bands)<4)throw Error('未取得有效首屏');
}
export async function capture(html,url,load,signal,trialWidth){
  const template=document.createElement('template');
  template.innerHTML=html;
  const root=template.content;
  const styles=[...root.querySelectorAll('style,link[rel~="stylesheet" i]')].filter(n=>!n.disabled);
  const pics=[...new Set([...root.querySelectorAll('img[src]')].map(n=>safeAsset(n.getAttribute('src'),url)).filter(Boolean))];
  const assets=new Map(),pictures=new Map();
  let skipped=0;
  const requests=[];
  for(const n of styles){
    if(n.localName!=='link')continue;
    const href=safeAsset(n.getAttribute('href'),url);
    if(href&&!requests.some(r=>r.href===href)&&requests.length<4)requests.push({href,kind:'css'});
  }
  for(const href of pics.slice(0,4))requests.push({href,kind:'image'});
  skipped+=Math.max(0,pics.length-4);
  async function next(){
    while(requests.length){
      signal?.throwIfAborted();
      const {href,kind}=requests.shift();
      try{
        const res=await load(href,kind);
        if(kind==='image')pictures.set(href,res.image);
        else assets.set(href,res.content);
      }catch{skipped++}
    }
  }
  if(!trialWidth)await Promise.all([next(),next()]);
  signal?.throwIfAborted();
  const sheets=styles.map(n=>{
    const text=n.localName==='style'?n.textContent:assets.get(safeAsset(n.getAttribute('href'),url));
    if(!text){skipped++;return ''}
    const media=n.getAttribute('media');
    return media?'@media '+media+'{'+text+'}':text;
  });
  const css=sheets.join('\n')+'\n*{animation:none!important;transition:none!important;cursor:auto!important}';
  const frame=document.createElement('iframe');
  frame.setAttribute('sandbox','allow-same-origin');
  frame.setAttribute('aria-hidden','true');
  frame.inert=true;
  frame.style.cssText='position:fixed;left:-20000px;top:0;visibility:hidden;pointer-events:none;border:0;max-width:none;';
  const views=[];
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('排版超时')),3000);
      frame.onload=()=>{clearTimeout(timer);resolve()};
      frame.srcdoc=shell;
      document.body.append(frame);
    });
    const doc=frame.contentDocument;
    const style=doc.createElement('style');
    style.textContent=css;
    doc.head.append(style);
    if(build(root,doc,url,pictures,trialWidth))skipped++;
    await Promise.allSettled([...doc.images].filter(i=>i.hasAttribute('src')).map(i=>i.decode()));
    for(const [width,height] of trialWidth?[[trialWidth,780]]:[[1280,800],[390,844]]){
      signal?.throwIfAborted();
      frame.style.width=width+'px';frame.style.height=height+'px';
      frame.getBoundingClientRect();
      const targets=[];
      for(const link of doc.querySelectorAll('a[data-destination]')){
        const r=link.getBoundingClientRect();
        if(r.width<2||r.height<2||r.bottom<=0||r.right<=0||r.top>=height||r.left>=width)continue;
        targets.push({x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),
          href:link.dataset.destination,label:(link.textContent.trim()||link.querySelector('img')?.alt||'').slice(0,65)});
        if(targets.length>=40)break;
      }
      let image;
      try{image=await raster(doc,width,height,trialWidth)}catch{skipped++;continue}
      views.push({width,height,targets,scrollWidth:doc.documentElement.scrollWidth,image,static:true});
    }
    if(!views.length)throw Error('未取得有效首屏');
    return {views,skipped};
  }finally{frame.remove()}
}
