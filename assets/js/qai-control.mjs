// One controller per turn, including nested harnesses. Unknown tools require review.
const local=new Set('list_skills load_skill list_files read_file workspace_search workspace_tree version_diff evidence_list get_now convert_timezone calculate_math estimate_cost todo_read extract_document cross_check contact'.split(' '));
const gated=new Set('confirm delete_file restore try_ui delegate_task memory_forget collect_readings field_experiment'.split(' '));
export function allowedInPlan(name){return (local.has(name)&&name!=='contact')||name==='ask_user'}

export function shortCopyLimit(text){
  if(!/(消息|文案|通知|短信|简介|短评|回复|标语|群里|朋友圈|一段话)/.test(text)||/每[条段项]|各.{0,4}字|文件|全文|附件|原文/.test(text))return 0;
  const match=String(text).match(/(?:不超过|别超过|最多|限|控制在|不要超过)\s*(\d{1,3})\s*个?字(?!节)|(\d{1,3})\s*个?字以?内/);
  return Number(match?.[1]||match?.[2]||0);
}

function element(parent,tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  parent.append(node);
  return node;
}
function promptDialog({title,questions,preview,choices,signal}){
  signal?.throwIfAborted();
  return new Promise(resolve=>{
    const dialog=element(document.body,'dialog');
    dialog.className='qai-decision';
    element(dialog,'h3',title);
    if(preview)element(dialog,'pre',preview);
    const fields=questions.map(({question,options=[]})=>{
      const label=element(dialog,'label',question);
      const field=element(label,'textarea');
      field.rows=2;
      field.maxLength=2000;
      if(Array.isArray(options)){
        const group=element(dialog,'div');
        for(const value of options.slice(0,5)){
          if(typeof value!=='string'||value.length>60||/上传|粘贴|贴给|回复里|我一行|upload|paste/i.test(value))continue;
          element(group,'button',value.slice(0,120)).onclick=()=>{field.value=value.slice(0,120);field.focus()};
        }
      }
      return field;
    });
    const actions=element(dialog,'footer');
    function finish(choice){
      signal?.removeEventListener('abort',cancel);
      dialog.close();
      dialog.remove();
      resolve({choice,answers:fields.map(f=>f.value.trim())});
    }
    const cancel=()=>finish(0);
    choices.forEach((text,i)=>{
      element(actions,'button',text).onclick=()=>{
        if(i&&questions[0].required&&!fields.some(f=>f.value.trim()))return fields[0].focus();
        finish(i);
      };
    });
    signal?.addEventListener('abort',cancel,{once:true});
    dialog.oncancel=cancel;
    dialog.showModal();
    fields[0].focus();
  });
}
export function turnControl({policy,limit,button,ask=promptDialog,record,signal}){
  const grants=new Set(),denied=new Set();
  // Child timeouts count execution time only. Exclude human decisions and pauses.
  const clocks=new Set();
  let deciding=false;
  const sync=()=>clocks.forEach(clock=>clock.sync());
  async function decide(opts){
    deciding=true;sync();
    try{return await ask(opts)}finally{deciding=false;sync()}
  }
  let pause,resume,count=0,queue=Promise.resolve(),questionsAsked=0;
  function serial(fn){
    const job=queue.then(fn);
    queue=job.catch(()=>{});
    return job;
  }
  function draw(){
    button.hidden=false;
    button.textContent=pause?'继续':'暂停';
    button.title=(pause?'继续任务':'在下一步前暂停')+' · 已请求 '+count+(limit?' / '+limit:'')+' 次';
  }
  button.onclick=()=>{
    if(pause){pause=null;resume()}
    else pause=new Promise(resolve=>{resume=resolve});
    sync();draw();
  };
  draw();
  async function wait(s){
    s?.throwIfAborted();
    while(pause){
      let cancel;
      const aborted=new Promise((_,reject)=>{cancel=()=>reject(s.reason);s?.addEventListener('abort',cancel,{once:true})});
      try{await Promise.race([pause,aborted])}finally{s?.removeEventListener('abort',cancel)}
      s?.throwIfAborted();
    }
  }
  return {
    deadline(ms){
      const controller=new AbortController();
      let remaining=ms,start,timer;
      const clock={
        signal:controller.signal,
        sync(){
          if(timer!=null){clearTimeout(timer);remaining-=performance.now()-start;timer=null}
          if(!pause&&!deciding){
            start=performance.now();
            timer=setTimeout(()=>controller.abort(new DOMException('子任务超时','TimeoutError')),remaining);
          }
        },
        close(){clearTimeout(timer);clocks.delete(clock)}
      };
      clocks.add(clock);clock.sync();return clock;
    },
    finish(){clocks.forEach(clock=>clock.close());button.hidden=true;button.onclick=null;pause=null;resume?.()},
    async beforeRequest(s){
      await wait(s);
      if(limit&&count>=limit)throw Error('已达到本轮 '+limit+' 次模型请求上限。可调整设置后继续。');
      count++;draw();
    },
    async beforeTool(name,args,s){
      await wait(s);
      const exchange=name==='calculate_math'&&args.fx;
      if(policy==='plan'&&(!allowedInPlan(name)||exchange))throw Error('计划阶段只读');
      if(policy!=='review'||(local.has(name)&&!exchange)||gated.has(name)||name==='ask_user')return;
      await serial(async()=>{
        await wait(s);
        const key=name+' '+JSON.stringify(args);
        const labels={filename:'文件',language:'语言',url:'网址',query:'查询',files:'挂载',packages:'依赖',content:'内容',code:'代码',tasks:'子任务',artifacts:'输出方式',file_id:'文件编号',write_back:'写回'};
        const preview=Object.entries(args)
          .sort(([a],[b])=>Number(['code','content'].includes(a))-Number(['code','content'].includes(b)))
          .map(([k,v])=>(Object.hasOwn(labels,k)?labels[k]:k)+'  '+(typeof v==='string'?(k==='code'||k==='content'?'\n'+v:JSON.stringify(v)):JSON.stringify(v,null,2))).join('\n\n');
        if(denied.has(key))throw Error('已拒绝，请更换方案。');
        if(grants.has(name))return;
        const title=({generate_document:'创建或更新文件',run_code:'运行代码',patch_file:'修改文件',web_search:'联网搜索',live_browser:'操作公开网页 · Cloudflare',browser:'访问网页',assign:'分派子任务',edit_table:'编辑表格',calculate_math:'联网查询汇率',fetch_url:'读取网址',fetch_urls:'批量读取网址',validate_artifact:'检查或修复文件',render_chart:'绘制图表',bundle_files:'打包文件',memory_update:'修改记忆',snapshot:'保存工作区快照'})[name]||name;
        const answer=await decide({title,preview,questions:[{question:'拒绝原因（选填）'}],
          choices:['拒绝','本轮允许此工具','仅允许这次'],signal:s});
        s?.throwIfAborted();
        if(!answer.choice){denied.add(key);throw Error('用户已拒绝，不得换工具绕过。'+answer.answers[0])}
        if(answer.choice===1)grants.add(name);
      });
      await wait(s);
    },
    questionTool:{
      mutating:true,activity:'等待你的答复',
      definition:{type:'function',function:{name:'ask_user',description:'缺少决定交付内容的事实或选择时一次问清。问题简短，每题一句。只问缺失的必要信息。需要填写事实的题不提供选项，只为互斥选择提供可直接采用的短答案，不提供上传或稍后回复之类的选项。禁止索取密码、验证码、令牌或代替操作审批。',
        parameters:{type:'object',properties:{questions:{type:'array',minItems:1,maxItems:3,items:{type:'object',properties:{
          question:{type:'string'},options:{type:'array',items:{type:'string'},maxItems:5}
        },required:['question']}}},required:['questions']}}},
      run:({questions})=>serial(async()=>{
        if(!Array.isArray(questions)||!questions.length||questions.length>3||questions.some(q=>typeof q?.question!=='string'||!q.question.trim()||q.question.length>500))throw Error('请提供 1 至 3 个简短问题');
        if(++questionsAsked>2)throw Error('按已有信息完成，注明缺项');
        const {choice,answers}=await decide({title:'需要你补充',questions:questions.map(q=>({...q,required:true})),choices:['跳过','继续'],signal});
        signal.throwIfAborted();
        if(!choice){questionsAsked=2;return {result:{ok:false,error:{code:'SKIPPED',message:'用户跳过，勿重复询问，不要编造'}},detail:'已跳过'}}
        const data=questions.map((q,i)=>({question:q.question,answer:answers[i]||'未填写'}));
        record(data.filter((_,i)=>answers[i]).map(q=>q.question.split(/[（(。？?]/)[0].slice(0,38)+' — '+q.answer).join('\n'));
        return {result:{ok:true,data},detail:'已答复'};
      })
    }
  };
}
