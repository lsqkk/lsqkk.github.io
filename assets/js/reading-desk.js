import { externalURL, createDesk, postURL, STORAGE_KEY, toMarkdown } from './reading-desk-store.mjs';
import {openHandoff} from './tool-handoff.mjs';
import { recentReading, resumeHref } from './reading-position.mjs';
const desk=createDesk();
const {articles,routes}=JSON.parse(document.getElementById('desk-data').textContent);
const $=id=>document.getElementById(id);
const make=(tag,className,text)=>{const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el;};
const articleByURL = new Map(articles.map(post => [post.url, post]));
const routeCards = routes.map(route => ({ ...route, card: $('route-' + route.id) }));
const groups = {
  ai: new Set(['人工智能', '机器学习']),
  build: new Set(['算法', '程序设计', '网站', '网站开发', '软件开发', '服务器运维', '数码', '自动化']),
  science: new Set(['物理', '数学', '研究方法', '自动化', '复习', '教育', '升学与志愿']),
  human: new Set(['随笔', '社会理论', '社会观察', '历史', '哲学', '科技与社会', '文化观察', '政治经济学', '书评', '影视与文艺', '公共讨论', '校园生活', '个人', '文化产业', '科技与商业', '美国政治', '身份与平等', '国际关系', '语言', '马克思主义', '网络文化', '劳工', '音乐', '摄影'])
};
let topic='all',offset=0,timer;
const budget=$('desk-time');
const presets = [...document.querySelectorAll('[data-budget]')];
const topicButtons = [...document.querySelectorAll('[data-topic]')];
const requested=Number(new URLSearchParams(location.search).get('time'));
if(requested>=3&&requested<=35)budget.value=String(Math.round(requested));
function status(message,undo) {
  const el=$('desk-status');el.replaceChildren(document.createTextNode(message));el.hidden=false;
  if(undo){const button=make('button','','撤销');button.type='button';button.addEventListener('click',()=>{undo();el.hidden=true;});el.append(button);}
  clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,8000);
}
function save(ok,message){status(ok?message:desk.error);return ok;}
function action(text,label,fn) {
  const button=make('button','',text);button.dataset.focusKey=label;button.type='button';button.setAttribute('aria-label',label);button.addEventListener('click',fn);return button;
}
function matches(data = desk.read(), shuffle = false) {
  $('desk-time-value').value=budget.value;
  presets.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.budget === budget.value)));
  const saved = new Map(data.queue.map(post => [post.url.split('#')[0], post]));
  const filtered = articles.filter(post =>
    (topic === 'all' || post.tags.some(tag => groups[topic].has(tag))) && !saved.get(postURL(post.url))?.completed
  );
  const candidates = filtered.filter(post => post.minutes <= Number(budget.value))
    .sort((a,b) => b.minutes - a.minutes || b.date.localeCompare(a.date) || a.file.localeCompare(b.file));
  if (shuffle) offset = offset + 3 >= candidates.length ? 0 : offset + 3;
  offset=Math.min(offset,Math.max(0,Math.floor((candidates.length-1)/3)*3));
  const list=$('desk-matches');list.replaceChildren();
  if(!candidates.length) {
    const message=make('p','desk-queue-empty','这个主题暂时没有适合当前时间的未读文章。');
    const nearest=filtered.length?Math.min(...filtered.map(p=>p.minutes)):0;
    if(nearest>Number(budget.value)&&nearest<=35) {
      message.append(action('留出 '+nearest+' 分钟 →','把阅读时间调到 '+nearest+' 分钟',()=>{budget.value=nearest;offset=0;matches();}));
    } else message.append(action('换个方向看看','清除兴趣筛选',()=>document.querySelector('[data-topic="all"]').click()));
    list.append(message);
  }
  for(const post of candidates.slice(offset,offset+3)) {
    const row=make('article','desk-match'),time=make('div','desk-match-time',String(post.minutes));
    time.append(make('small','','分钟'));row.append(time);
    const body=make('div'),heading=make('h3'),link=make('a','',post.title);link.href=resumeHref(postURL(post.url));heading.append(link);body.append(heading);
    if (post.description && post.description !== post.title) body.append(make('p','',post.description));
    const meta = make('div', 'desk-match-meta');
    for (const tag of post.tags.slice(0, 3)) {
      const tagLink = make('a', '', '#' + tag);
      tagLink.href = '/posts/?tag=' + encodeURIComponent(tag);
      meta.append(tagLink);
    }
    body.append(meta);row.append(body);
    const bookmarked = saved.has(postURL(post.url));
    const button=action(bookmarked?'✓':'+',(bookmarked?'移出':'加入')+'待读：'+post.title,()=>{save(desk.toggle(post),bookmarked?'已移出待读清单':'已加入待读清单');});
    button.dataset.focusKey='match:'+post.url;button.setAttribute('aria-pressed',String(bookmarked));row.append(button);list.append(row);
  }
  $('desk-match-status').textContent='找到 '+candidates.length+' 篇 · 按每篇预计时长筛选';
  $('desk-shuffle').disabled=candidates.length<=3;
}
const selectedClips = new Set();
const sendNotes = $('desk-send-md');
const updateSendNotes = () => { sendNotes.disabled = selectedClips.size === 0; };
sendNotes.onclick = () => {
  const clips = desk.read().clips.filter((clip) => selectedClips.has(clip.id));
  if (!clips.length) { status('先选中要整理的摘录。'); return; }
  openHandoff(sendNotes, 'editor', '拾页摘录', toMarkdown({ queue: [], clips }, location.origin));
};

const linkForm = $('desk-link-form');
linkForm.addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('desk-link-url');
  const feedback = $('desk-link-feedback');
  const button = linkForm.querySelector('button');
  const url = externalURL(input.value.trim());
  if (!url) { feedback.textContent = '请输入完整的 HTTPS 链接。'; return; }
  input.disabled = button.disabled = true;
  feedback.textContent = '正在读取网页信息…';
  const fallback = { url, source: url, title: new URL(url).hostname };
  let card = fallback;
  try {
    const api = $('desk-main').dataset.apiBase;
    const query = new URLSearchParams({ kind: 'link', url });
    const response = await fetch(api + '/api/remote-import?' + query, { signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const data = await response.json();
      if (externalURL(data.url) && typeof data.title === 'string' && data.title.trim()) {
        card = { ...data, source: url };
      }
    }
  } catch { /* The original link is still a valid bookmark. */ }
  if (desk.saveLink(card)) {
    feedback.textContent = card === fallback ? '已收藏原链接，暂时无法读取网页信息。' : '已收藏网页。';
    input.value = '';
  } else feedback.textContent = desk.error;
  input.disabled = button.disabled = false;
});

function queue(data) {
  const waiting=data.queue.filter(item=>!item.completed),list=$('desk-queue-list');
  document.querySelector('[data-queue-count]').textContent = waiting.length;
  const knownMinutes = waiting.reduce((sum,item)=>sum+item.minutes,0);
  const finished = data.queue.length - waiting.length;
  $('desk-queue-summary').textContent = waiting.length + ' 项待读 · ' + finished + ' 项已读'
    + (knownMinutes ? ' · 站内文章约 ' + knownMinutes + ' 分钟' : '');
  list.replaceChildren();
  if(!data.queue.length)list.append(make('p','desk-queue-empty','还没有书签。点文章旁的 +，也可以收藏整条路线。'));
  data.queue.forEach((post,index)=>{
    const row=make('article','desk-queue-item'+(post.completed?' is-complete':'')),link=make('a','',post.title);link.href=post.external||post.completed?post.url:resumeHref(post.url);
    if (post.external) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (post.image) {
        const cover = make('img', 'desk-link-cover');
        cover.alt = '';
        cover.loading = 'lazy';
        cover.referrerPolicy = 'no-referrer';
        cover.addEventListener('error', () => cover.remove(), { once: true });
        cover.src = post.image;
        link.prepend(cover);
      }
    }
    row.append(link,make('small','',post.completed?'已读完':post.external?new URL(post.url).hostname:'约 '+post.minutes+' 分钟'));
    if (post.description) row.append(make('p', 'desk-link-description', post.description));
    const controls=make('div','desk-queue-controls');
    const complete=action(post.completed?'重新待读':'标为读完',(post.completed?'重新待读：':'标为读完：')+post.title,()=>{if(!desk.complete(post.url))status(desk.error);});
    complete.dataset.focusKey='complete:'+post.url;complete.setAttribute('aria-pressed',String(post.completed));controls.append(complete);
    for(const [text,delta,label] of [['↑',-1,'上移'],['↓',1,'下移']]) {
      const button=action(text,label+'：'+post.title,()=>{if(!desk.move(post.url,delta))status(desk.error);});button.disabled=delta<0?index===0:index===data.queue.length-1;controls.append(button);
    }
    controls.append(action('移除','移除：'+post.title,()=>save(desk.remove(post.url),'已移出清单')));row.append(controls);list.append(row);
  });
}
function notes() {
  const data=desk.read(),list=$('desk-notes-list');list.replaceChildren();
  const ids=new Set(data.clips.map(clip=>clip.id));
  for(const id of selectedClips)if(!ids.has(id))selectedClips.delete(id);
  updateSendNotes();
  document.querySelector('[data-note-count]').textContent=data.clips.length;
  if(!data.clips.length){
    const empty=make('div','desk-note-empty'),body=make('div');empty.append(make('span','','“'));
    body.append(make('h3','','让一句话，成为下一次思考的起点。'));
    const p=make('p','','在文章中选中一段文字，点「摘录到拾页」，再回到这里写下想法。');
    const a=make('a','','从一篇文章开始 ↗');a.href='/posts/2025/2514';p.append(document.createElement('br'),a);body.append(p);empty.append(body);list.append(empty);return;
  }
  for(const clip of data.clips) {
    const row=make('article','desk-note'),source=make('div');source.append(make('blockquote','',clip.text));
    const link=make('a','desk-note-source','出自 '+clip.title+' ↗');link.href=clip.url;source.append(link);
    const pick=make('label','desk-note-pick');
    const checkbox=make('input');
    checkbox.type='checkbox';checkbox.checked=selectedClips.has(clip.id);
    checkbox.setAttribute('aria-label','选择摘录：'+clip.title);
    checkbox.onchange=()=>{if(checkbox.checked)selectedClips.add(clip.id);else selectedClips.delete(clip.id);updateSendNotes();};
    pick.append(checkbox,'加入接力笔记');source.append(pick);
    const thought=make('div','desk-note-thought'),label=make('label','','此刻，我想到……');label.htmlFor=clip.id;
    const input=make('textarea');input.id=clip.id;input.value=clip.note;input.maxLength=4000;input.placeholder='和某段经历、另一个问题，或者另一篇文章的联系。';
    const bottom=make('div','desk-note-bottom'),saved=make('span','',clip.note?'已保存在此浏览器':'只对你自己可见');
    input.addEventListener('input',()=>{const ok=desk.note(clip.id,input.value);saved.textContent=ok?'已保存在此浏览器':'保存失败，请复制保留文字';if(!ok)status(desk.error);});
    bottom.append(saved,action('移除摘录','移除摘录：'+clip.title,()=>{
      if(desk.removeClip(clip.id)){notes();status('已移除摘录',()=>{desk.import({version:1,queue:[],clips:[clip]});notes();});}else status(desk.error);
    }));
    thought.append(label,input,bottom);row.append(source,thought);list.append(row);
  }
}
function updateResume() {
  const recent = recentReading();
  const banner = $('desk-continue');
  banner.hidden = !recent;
  if (!recent) return;
  const title = $('desk-recent-link');
  title.href = recent.href;
  title.textContent = recent.title;
  $('desk-resume-link').href = recent.href;
}

function updateRoutes(data) {
  const completed = new Set(data.queue.filter(post => post.completed && !post.external).map(post => post.url.split('#')[0]));
  for (const { card, urls } of routeCards) {
    let count = 0;
    let nextURL = '';
    for (const row of card.querySelectorAll('[data-route-step]')) {
      const url = postURL(row.dataset.routeStep);
      const done = completed.has(url);
      row.classList.toggle('is-complete', done);
      row.querySelector('[data-step-complete]').hidden = !done;
      if (done) count++;
      else if (!nextURL) nextURL = url;
      row.querySelector('a').href = done ? url : resumeHref(url);
    }
    const progress = card.querySelector('[data-route-progress]');
    progress.hidden = false;
    progress.querySelector('progress').value = count;
    progress.querySelector('[data-route-count]').textContent = count === urls.length ? '全路线读完' : '已读 ' + count + ' / ' + urls.length;

    const next = card.querySelector('[data-route-next]');
    next.hidden = !nextURL;
    if (nextURL) {
      const index = urls.findIndex(url => postURL(url) === nextURL);
      const href = resumeHref(nextURL);
      next.href = href;
      next.textContent = index === 0 && !count && href === nextURL
        ? '从第一篇开始 →' : '继续第 ' + (index + 1) + ' 篇 →';
    }
  }
}

function refresh() {
  const active = document.activeElement;
  const key = active?.dataset.focusKey;
  const data = desk.read();
  matches(data);
  queue(data);
  updateRoutes(data);
  updateResume();
  document.querySelector('[data-note-count]').textContent = data.clips.length;
  if (!key) return;
  const next = [...document.querySelectorAll('[data-focus-key]')].find(el => el.dataset.focusKey === key);
  if (next && !next.disabled) next.focus({ preventScroll: true });
  else if (active.closest('.desk-queue-controls')) $('queue-title').focus({ preventScroll: true });
}

function resetSuggestions() {
  offset = 0;
  matches();
}
budget.addEventListener('input', resetSuggestions);
presets.forEach(button => button.addEventListener('click', () => {
  budget.value = button.dataset.budget;
  resetSuggestions();
}));
topicButtons.forEach(button => button.addEventListener('click', () => {
  topic = button.dataset.topic;
  topicButtons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  resetSuggestions();
}));
$('desk-shuffle').addEventListener('click', () => matches(desk.read(), true));
for (const { card, title, urls } of routeCards) {
  card.querySelector('[data-add-path]').addEventListener('click', () => {
    const saved = new Set(desk.read().queue.map(post => post.url.split('#')[0]));
    const remaining = urls.filter(url => !saved.has(postURL(url))).map(url => articleByURL.get(url));
    if (!remaining.length) status('「' + title + '」已在书签中');
    else save(desk.add(remaining), '已加入 ' + remaining.length + ' 篇 · ' + title);
  });
}
function download(content,name,type) {
  const url=URL.createObjectURL(new Blob([content],{type})),a=make('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('desk-export-md').addEventListener('click',()=>{
  const data=desk.read();if(!data.queue.length&&!data.clips.length){status('先留下一篇文章或一段摘录，再导出手记。');return;}
  download(toMarkdown(data,location.origin),'拾页-阅读手记.md','text/markdown;charset=utf-8');status('手记已导出，包含原文出处。');
});
$('desk-export-json').addEventListener('click',()=>{download(JSON.stringify(desk.read(),null,2),'拾页-备份.json','application/json');status('备份已导出，换设备后可导入。');});
$('desk-import').addEventListener('change',async event=>{
  const file=event.target.files[0];if(!file)return;
  try {if(file.size>1024*1024)throw new Error('文件过大，请选择小于 1 MB 的拾页备份。');const ok=desk.import(JSON.parse(await file.text()));save(ok,'已合并备份，重复内容自动跳过');if(ok){refresh();notes();}}
  catch(error){status(error instanceof SyntaxError?'无法读取 JSON 文件，请选择拾页导出的备份。':error.message);}
  finally {event.target.value='';}
});
window.addEventListener('quark:desk-updated',refresh);
window.addEventListener('storage', event => {
  if (event.key === STORAGE_KEY || event.key === null) {
    refresh();
    if (document.activeElement?.tagName !== 'TEXTAREA') notes();
    else status('另一页更新了拾页。完成当前编辑后刷新可查看。');
  } else {
    updateResume();
    updateRoutes(desk.read());
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted) refresh();
});
refresh();notes();
