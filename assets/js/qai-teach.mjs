// Character n-grams for Chinese, full words for Latin text. Train and predict on device.
function terms(text) {
  const words=String(text).slice(0,1200).normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu) || [];
  const set=new Set();
  for (const word of words) {
    if (/^[a-z0-9]/.test(word)) set.add(word);
    else for (let i=0;i<word.length;i++) {
      set.add(word[i]);
      if (i+1<word.length) set.add(word.slice(i,i+2));
    }
  }
  return [...set];
}
function unit(v) {
  let norm=0;
  for (const n of v.values()) norm+=n*n;
  for (const [k,n] of v) v.set(k,n/Math.sqrt(norm));
  return v;
}
export function train(rows) {
  const freq=new Map();
  const tokens=rows.map(terms);
  for (const list of tokens) for (const t of list) freq.set(t,(freq.get(t)||0)+1);
  const vectors=tokens.map(list=>unit(new Map(list.map(t=>[t,(t.length===1?0.42:1)*(1+Math.log((rows.length+1)/(freq.get(t)+1)))]))));
  return labels=>{
    const centers=[new Map(),new Map()];
    for (const [index,label] of labels) for (const [t,w] of vectors[index]) {
      const c=centers[label];
      c.set(t,(c.get(t)||0)+w);
    }
    centers.forEach(unit);
    const ready=centers.every(c=>c.size);
    return vectors.map((v,i)=>{
      let margin=0, strength=0;
      const reasons=[];
      for (const [t,w] of v) {
        const left=centers[0].get(t)||0, right=centers[1].get(t)||0;
        const d=w*(left-right);
        strength+=w*(left+right);
        margin+=d;
        if (d) reasons.push([t,d]);
      }
      const manual=labels.has(i);
      const pick=manual?labels.get(i):!ready||Math.abs(margin)<0.075?null:margin>0?0:1;
      return {i,manual,pick,margin,strength,why:reasons.filter(([,d])=>d*margin>0).sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,3).map(([t])=>t)};
    });
  };
}

const demo=['付款两次，申请退回多扣款项','网页打开就闪退','重复扣款怎么退款','导出报错，页面闪退','申请退款，商品已退回','打开页面后一直白屏','订单显示已付款又扣款','登录后报错无法打开网页','退回的款项何时到账','如何修改收货地址'];
function add(parent,tag,text) {
  const e=document.createElement(tag);
  if (text!=null) e.textContent=text;
  parent.append(e);
  return e;
}
function btn(parent,label,fn) {
  const b=add(parent,'button',label);
  b.type='button'; b.onclick=fn;
  return b;
}
function download(name,content) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([content])); a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),500);
}
const cell=v=>'"'+String(v).replace(/^([=+@\-\t\r])/,"'$1").replaceAll('"','""')+'"';

export function teach(args={},signal) {
  const dialog=add(document.body,'dialog');
  dialog.className='field-dialog teach-dialog';
  return new Promise(resolve=>{
    const close=value=>{ dialog.close(); dialog.remove(); resolve(value); };
    signal?.addEventListener('abort',()=>close(null),{once:true});
    dialog.oncancel=()=>close(null);
    add(dialog,'small','Q-AI   /   本机训练 · 不消耗 Token');
    add(dialog,'h2','教我分两类');
    add(dialog,'p','把文本按行放进来。点几条例子，观察哪些行跟着改变。原文不进入对话和工作区，只有点击交回汇总才会传递类别名与计数。');
    const names=add(dialog,'div');
    const fields=[0,1].map(i=>{
      const f=add(names,'input');
      f.value=String(args.labels?.[i] || ['退款相关','技术故障'][i]).slice(0,30);
      f.maxLength=30; f.ariaLabel='类别 '+(i+1);
      return f;
    });
    const input=add(dialog,'textarea');
    input.placeholder='每行一条，支持粘贴表格中的一列';
    input.rows=5;
    const file=add(dialog,'input');
    file.type='file'; file.accept='.txt,.csv,.tsv';
    const note=add(dialog,'p','最多 5000 行 / 50 万字符。用每行前 1200 字匹配词形，不能理解语义。');
    file.onchange=async()=>{
      const src=file.files[0];
      if (!src) return;
      if (src.size>2000000) {note.textContent='文件过大，请拆分';return;}
      input.value=await src.text();
    };
    btn(dialog,'载入示例',()=>{input.value=demo.join('\n');});
    btn(dialog,'开始教',()=>{
      const rows=input.value.split(/\r?\n/).filter(x=>x.trim());
      const labels=fields.map(f=>f.value.trim());
      if (!labels.every(Boolean)||labels[0]===labels[1]||rows.length<2||rows.length>5000||input.value.length>500000) {
        note.textContent='请输入两个不同类别和 2–5000 条文本，总长度不超过 50 万字。';return;
      }
      const predict=train(rows);
      const history=[],known=new Map();
      let last=[],focus=null,page=0;
      function draw() {
        dialog.replaceChildren();
        const results=predict(known);
        const changed=results.filter((r,i)=>last.length&&!r.manual&&last[i].pick!==r.pick).length;
        last=results;
        const counts=[0,1,null].map(p=>results.filter(r=>r.pick===p).length);
        const summary={labels,counts:counts.slice(0,2),unresolved:counts[2],manually_labeled:known.size,total:rows.length,
          method:'本地词形相似度推断，含人工标签，未独立评估准确率。'};
        add(dialog,'small','人工标注 '+known.size+' / '+rows.length+' · 本次带动 '+changed+' 行变化');
        const bar=add(dialog,'div'); bar.className='teach-bar';
        counts.forEach(n=>{const span=add(bar,'span');span.style.width=100*n/rows.length+'%';});
        add(dialog,'p',labels[0]+' '+counts[0]+'　'+labels[1]+' '+counts[1]+'　待判断 '+counts[2]);
        const queue=results.filter(r=>!r.manual).sort((a,b)=>Math.abs(a.margin)-Math.abs(b.margin)||b.strength-a.strength);
        const row=results[focus] || queue[0];
        if (row) {
          add(dialog,'h3',focus!=null?'重新标注':known.size?'下一条 · 优先判断分歧最大的样本':'选一条示范');
          add(dialog,'blockquote',rows[row.i]);
          add(dialog,'p','相似词 '+(row.why.join(' · ')||'暂无')+'　当前 '+(labels[row.pick]||'待判断'));
          labels.forEach((label,k)=>btn(dialog,label,()=>{
            history.push([row.i,known.get(row.i)]);
            known.set(row.i,k);focus=null;draw();
          }));
        }
        if (history.length) btn(dialog,'撤销',()=>{
          const [i,prev]=history.pop();
          if (prev==null) known.delete(i); else known.set(i,prev);
          focus=null;draw();
        });
        const list=add(dialog,'div');list.className='teach-list';
        for(const r of results.slice(page,page+20)) btn(list,(r.manual?'✓ ':'')+(labels[r.pick]||'待判断')+' · '+rows[r.i].slice(0,100),()=>{focus=r.i;draw();});
        if (page) btn(dialog,'上一页',()=>{page-=20;draw();});
        if (page+20<rows.length) btn(dialog,'下一页',()=>{page+=20;draw();});
        btn(dialog,'下载逐行 CSV',()=>download('classified.csv','\ufeff原文,类别,来源,相似词\r\n'+results.map(r=>
          [rows[r.i],labels[r.pick]||'待判断',r.manual?'人工':r.pick==null?'未分类':'推断',r.why.join(' ')].map(cell).join(',')).join('\r\n')));
        btn(dialog,'仅交回类别与计数',()=>close(summary));
        btn(dialog,'关闭并丢弃',()=>close(null));
      }
      draw();
    });
    btn(dialog,'关闭',()=>close(null));
    dialog.showModal();
  });
}
