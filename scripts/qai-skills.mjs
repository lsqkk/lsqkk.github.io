import fs from 'node:fs';
import {load} from 'js-yaml';
const names={'parallel-work':'分工与交叉核对','browse-pages':'浏览与网页验收','field-work':'现场采集与设备协作'};
const items=Object.entries(names).map(([id,name])=>{
  const raw=fs.readFileSync('skills/qai/'+id+'/SKILL.md','utf8').replaceAll('\r\n','\n');
  const parts=raw.match(/^---\n([\s\S]+?)\n---\n([\s\S]+)$/);
  if(!parts)throw Error('Missing skill metadata: '+id);
  const meta=load(parts[1]);
  if(meta.name!==id||!meta.description?.trim()||!parts[2].trim())throw Error('Invalid skill: '+id);
  return {id,name,summary:meta.description,content:parts[2].trim()};
});
const output='// Generated from skills/qai by scripts/qai-skills.mjs\nexport default '+JSON.stringify(items,null,2)+';\n';
const dest='assets/js/qai-manuals.mjs';
if(!fs.existsSync(dest)||fs.readFileSync(dest,'utf8').replaceAll('\r\n','\n')!==output)fs.writeFileSync(dest,output);
