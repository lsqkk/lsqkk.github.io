const icons = {
  text:'M4 5h16M4 10h16M4 15h10M4 20h6',
  pen:'m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z',
  table:'M3 4h18v16H3z M3 10h18M3 15h18M10 10v10',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  code:'m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  talk:'M3 4h18v13H9l-6 4z M7 9h10M7 13h6',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l4 2',
  idea:'M9 21h6M9 17c0-3-4-4-4-9a7 7 0 0 1 14 0c0 5-4 6-4 9z',
  graph:'M4 18v-5m5 5V6m5 12V9m5 9V3',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  motion:'M2 12h4l3-8 5 16 3-8h5',
  sound:'M3 10v4m4-8v12M11 3v18m4-14v10m4-8v6m3-4v2',
};
const labs = [
  ['talk','请朋友盲选','把两版标题随机展示给朋友，看看大家更想点哪一个。','blind'],
  ['table','批量分两类','贴一列评论，给两类各选几个例子，再下载分类表。','teach'],
  ['sound','比较声音','用同一台手机在两个位置各测四秒，比较声音强弱。','sound'],
  ['motion','比较振动','把手机分别放在两个平面上，记录并对比振动。','motion'],
];

// Only a deliberate click changes the examples in view. New chats advance the deck.
const decks = {
  work:[
    ['text','整理会议记录','提取决定、负责人和待办','把下面的会议记录整理成决议和待办表，标明负责人、截止时间和还没定下来的问题。缺失的内容请留空。\n\n'],
    ['table','分析表格','找出趋势和异常值','请分析我上传的表格。先检查缺失值与重复记录，再找出主要趋势和异常，给我一张图和可以下载的明细。'],
    ['search','比较几个方案','查来源，列出差异和取舍','帮我比较【候选方案】。我最在意的是【优先条件】。请核对最新资料，注明来源，并说明什么情况下应当换一个选择。'],
    ['pen','修改文稿','保留原意，删掉重复表达','请帮我修改下面的文稿。保留事实和我的说话习惯，删掉重复、空泛的表达，给我完整修改稿和几处关键改动的理由。\n\n'],
    ['time','拆解项目','倒排时间和每周交付物','我打算在【日期】前完成【目标】。按依赖关系倒排，列出每周要交付的东西，以及今天能开始的第一步。'],
    ['code','排查报错','从报错定位到验证修复','根据下面的代码和完整报错定位原因。给出尽可能小的修复，并用一个可复现的例子验证。\n\n'],
    ['book','读一份长文档','梳理结论、依据和疑点','请读我提供的文档，挑出最值得关注的五点。每点列出依据和原文位置，再指出还不能确定的地方。'],
    labs[0],
    ['graph','做一张图','按数据选图，标出关键变化','把下面的数据做成图表，说明单位，标出最重要的变化，并附上可下载的图和数据。\n\n'],
    ['pen','起草一封邮件','交代背景，写清希望对方做什么','帮我给【收件人】写一封邮件。我要说明【背景】，希望对方在【时间】前【行动】。语气自然，附上主题。'],
    ['text','整理零散资料','按主题归类，合并重复项','把下面的材料按主题归类。合并重复内容，指出相互矛盾的说法，整理成一份可下载的 Markdown 文件。\n\n'],
    labs[1],
    ['search','查证一段说法','区分事实和推测','逐条查证下面这段话，尽量找原始出处。标明支持、反驳和证据不足的部分，附上链接。\n\n'],
    ['code','做一个小工具','生成可以直接打开的网页','做一个能离线使用的单文件网页，用来【用途】。提供示例输入，处理错误情况，并给我 HTML 文件。'],
    ['time','安排一趟旅行','串联路线，估算时间和费用','帮我规划【目的地】的【天数】日行程。按每天路线安排交通、用时和花费，并给出雨天备选。'],
    labs[2],
    ['book','准备演讲','从大纲到每页讲稿','准备一场面向【听众】的【时长】分钟演讲，主题是【主题】。逐页列出观点、例子和口头讲稿。'],
    ['table','核对两个版本','列出新增、删除和修改','比较我提供的两份材料，按主题列出新增、删除和修改的内容，标注原文位置和可能的影响。'],
    ['text','整理本周进展','从工作记录生成周报','把下面的工作记录整理成周报，区分已完成、还在推进、需要协助和下周计划。\n\n'],
    labs[3],
  ],
  chat:[
    ['idea','解释一个概念','从一个生活里的例子说起','用一个日常生活里的例子讲清楚【概念】，然后问我一个问题，看看我有没有理解。'],
    ['talk','帮我想想怎么回','自然一点，也把态度说清楚','下面这条消息我该怎么回？给我两个自然的版本，一个直接一点，一个委婉一点。\n\n'],
    ['book','陪我读一段话','换种说法，理清前后关系','这段话我读得有些吃力。请换一种说法解释它，再讲讲作者是怎么得出结论的。\n\n'],
    ['search','一起做选择','先问清我在意什么','我在【选项】之间犹豫。先问我一个最能影响选择的问题，每次只问一个，帮我想清楚取舍。'],
    ['talk','练习英语对话','聊几句再帮我纠正','我们用英语聊聊周末计划。你先开口，每次只说一两句，等我回答后帮我纠正最明显的一处问题。'],
    ['pen','换一种表达','把一句话说得更顺','帮我把这句话改得更自然，保留原来的语气，给三个不同的说法。\n\n'],
    ['idea','换个角度想','找出我没考虑到的情况','关于【我的想法】，请找一个有说服力的反例。什么条件会让我改变看法？'],
    ['time','安排今天','理一理轻重缓急','今天有几件事要做，陪我排一下先后顺序。先问我有什么安排，别急着列计划。'],
    ['book','推荐一本书','根据我喜欢的书来选','我喜欢【书名】，尤其喜欢【原因】。再推荐三本书，说说它们各自哪里可能打动我。'],
    ['code','看懂一段代码','跟着一个输入走一遍','用一个具体输入带我读懂这段代码，告诉我关键变量是怎么变的。\n\n'],
    ['talk','模拟一次面试','一次一题，答完再点评','请扮演【岗位】的面试官，一次问我一个问题。我回答后给具体反馈，再继续下一题。'],
    ['idea','找点灵感','从不同方向想几个点子','我在想【主题】。请给五个方向不同的点子，每个配一个能马上尝试的小例子。'],
  ],
};

export function initStarters(launch) {
  const get=id=>document.getElementById(id);
  const input=get('user-input');
  const modal=get('lab-list');
  const positions={chat:0,work:0};
  let mode;
  function tile([icon,title,description,value]) {
    const b=document.createElement('button');
    b.type='button';
    b.className='task-tile';
    const tool=labs.some(item=>item[3]===value);
    if (tool) b.dataset.lab=value;
    b.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[icon]+'"/></svg><strong></strong><small></small>';
    b.querySelector('strong').textContent=title;
    b.querySelector('small').textContent=description;
    b.onclick=()=>{
      if (tool) { modal.close(); launch(value); return; }
      const draft=input.value;
      input.value=value+(draft ? (value.endsWith('\n')?'':'\n\n')+draft : '');
      input.dispatchEvent(new Event('input'));
      input.focus();
      const slot=/【[^】]+】/.exec(value);
      if (slot) input.setSelectionRange(slot.index,slot.index+slot[0].length);
    };
    return b;
  }
  function show(next,advance=false) {
    mode=next;
    if (advance) positions[mode]=(positions[mode]+4)%decks[mode].length;
    const work=mode==='work';
    const profile=window.QuarkUserProfile?.getProfile?.();
    if (profile?.login) {
      const h=new Date().getHours();
      const period=h<6?'夜深了':h<12?'早上好':h<14?'中午好':h<18?'下午好':'晚上好';
      get('greeting-title').textContent=`${period}，${profile.nickname || profile.login}`;
    } else {
      get('greeting-title').textContent=work?'今天要做什么？':'想聊点什么？';
    }
    get('starter-label').textContent=work?'常用任务':'从这里聊起';
    get('open-labs').hidden=!work;
    input.placeholder=work?'描述任务，或添加文件…':'写下你的问题…';
    const offset=positions[mode];
    get('starter-grid').replaceChildren(...decks[mode].slice(offset,offset+4).map(tile));
  }
  get('lab-items').replaceChildren(...labs.map(tile));
  get('open-labs').onclick=()=>modal.showModal();
  get('rotate-starters').onclick=()=>show(mode,true);
  return show;
}
