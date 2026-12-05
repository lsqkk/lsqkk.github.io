import {createDesk} from './reading-desk-store.mjs';
import {recentReading,resumeHref} from './reading-position.mjs';
const desk=createDesk();
function sync() {
  const data=desk.read(),waiting=data.queue.filter(item=>!item.completed),recent=recentReading();
  for(const el of document.querySelectorAll('[data-desk-home-summary]')) {
    el.replaceChildren();el.hidden=!recent&&!waiting.length&&!data.clips.length;
    if(el.hidden)continue;
    const a=document.createElement('a');
    a.href=recent?.href||(waiting.length?resumeHref(waiting[0].url):'/desk/#notes');
    if (recent || waiting.length) {
      const label=document.createElement('span');
      label.className='desk-resume-label';
      label.textContent='继续阅读';
      a.append(label, recent?.title || waiting[0].title);
    } else {
      a.textContent='查看我的摘录';
    }
    el.append(a);
    const counts=[waiting.length && `${waiting.length} 篇待读`, data.clips.length && `${data.clips.length} 条摘录`].filter(Boolean);
    if (counts.length) {
      const small=document.createElement('small');
      small.textContent=counts.join(' · ');
      el.append(small);
    }
  }
}
sync();window.addEventListener('storage',sync);window.addEventListener('quark:desk-updated',sync);
