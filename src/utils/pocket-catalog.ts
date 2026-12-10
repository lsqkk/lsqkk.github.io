import registry from '../../assets/data/features.json';
import { getFeatureGroups } from '../../assets/js/feature-catalog.mjs';

const areas = { tool: '工具', a: '实验室', games: '游戏', blog: '功能' };
const entries = Object.entries(areas).flatMap(([directory, area]) =>
  getFeatureGroups(registry, directory).flatMap(group => group.items
    .filter(item => item.href.startsWith('/'))
    .map(item => ({ name: item.name, path: item.href.replace(/\/$/, '') || '/', area }))),
);
export const pocketCatalog = [...new Map(entries.map(item => [item.path, item])).values()];
