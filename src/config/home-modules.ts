export const homeModules = [
  { key: 'homeWorkbench', label: '拾页与收藏' },
  { key: 'homeShowcase', label: '推荐功能' },
  { key: 'homeWelcome', label: '时间与问候', sidebar: ['datetime_display', 'greeting_tip', 'ip_greeting'] },
  { key: 'homeOnline', label: '在线访客', sidebar: ['online_preview'] },
  { key: 'homeRepository', label: '网站源码', sidebar: ['github_promo'] },
  { key: 'homeUpdates', label: '最近更新', sidebar: ['latest_updates'] },
  { key: 'homeNotices', label: '通知中心', sidebar: ['announcement'] },
  { key: 'homeGuestbook', label: '留言预览', sidebar: ['comments'] },
  { key: 'homeFriends', label: '友链', sidebar: ['friend_links'] },
] as const;
