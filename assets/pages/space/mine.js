import { readDesk } from '../../js/reading-desk-store.mjs';
import { readingHistory, resumeHref } from '../../js/reading-position.mjs';

const mine = document.getElementById('mySpace');
function refresh() {
  if (mine.hidden) return;
  const { queue, clips } = readDesk();
  const pending = queue.filter(item => !item.completed);
  document.getElementById('mineQueue').textContent = '待读 ' + pending.length;
  document.getElementById('mineNotes').textContent = '摘录 ' + clips.length;
  const list = document.getElementById('mineReading');
  list.replaceChildren();
  const history = readingHistory();
  for (const item of history) {
    add(item.href, item.title, Math.round(item.fraction * 100) + '%');
  }
  if (!history.length) {
    for (const item of pending.slice(0, 3)) {
      add(item.external ? item.url : resumeHref(item.url), item.title, item.external ? '站外 ↗' : item.minutes + ' 分钟');
    }
  }
  if (!list.childElementCount) add('/desk/?time=5', '挑一篇短文开始阅读', '5 分钟 →');

  function add(url, title, hint) {
    const link = document.createElement('a');
    link.href = url;
    const label = document.createElement('span');
    label.textContent = title;
    const small = document.createElement('small');
    small.textContent = hint;
    link.append(label, small);
    list.append(link);
  }
}
refresh();
for (const event of ['storage', 'pageshow', 'quark:desk-updated', 'space:mine']) {
  window.addEventListener(event, refresh);
}
