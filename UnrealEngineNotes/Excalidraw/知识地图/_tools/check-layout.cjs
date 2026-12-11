// Manual, read-only layout audit for this vault. No watcher and no writes.
const fs=require('fs'),path=require('path'),vm=require('vm');
const root=path.resolve(__dirname,'../../..'),dir=path.join(root,'Excalidraw/知识地图');
let lz;
function decompress(s){
 if(!lz){
  // Reuse only the isolated LZ-string codec embedded in installed plugin 2.30.0.
  // Stop on an unfamiliar bundle; never execute the entire plugin.
  const code=fs.readFileSync(path.join(root,'.obsidian/plugins/obsidian-excalidraw-plugin/main.js'),'utf8');
  const start=code.indexOf('var Mr,Pr={exports:{}};function Lr()'),end=code.indexOf('var Nr=Lr(),Fr=Rr(Nr);',start);
  if(start<0||end<0||end-start>12000)throw Error('Unknown codec bundle; use plugin to decompress drawings before auditing.');
  lz=vm.runInNewContext(code.slice(start,end)+';Lr()',{},{timeout:1000});
 }
 return lz.decompressFromBase64(s.replace(/\s/g,''));
}
let total=0,errors=0;
for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.excalidraw.md'))){
 const problems=[];
 try{
  const s=fs.readFileSync(path.join(dir,name),'utf8').replaceAll('\r\n','\n');
  const m=s.match(/```(compressed-json|json)\n([\s\S]*?)\n```/);if(!m)throw Error('Missing drawing data');
  const scene=JSON.parse(m[1]==='json'?m[2]:decompress(m[2]));
  const es=scene.elements.filter(e=>!e.isDeleted),ts=es.filter(e=>e.type==='text');total+=ts.length;
  if(new Set(es.map(e=>e.id)).size!==es.length)problems.push('Duplicate element IDs');
  const body=s.split('## Text Elements\n')[1]?.split('## Element Links')[0];if(body===undefined)throw Error('Missing Text Elements');
  const entries=new Map();let at=0;
  // Same block-boundary semantics as the installed plugin reader.
  for(const m of body.matchAll(/\s\^(.{8})[\n]+/g)){entries.set(m[1],body.substring(at,m.index));at=m.index+m[0].length;}
  for(const t of ts){
   const raw=entries.get(t.id);
   if(raw===undefined)problems.push('Missing text index '+t.id);
   else{if(/^\n/.test(raw))problems.push('Leading blank line '+t.id);if(t.rawText!==raw)problems.push('Text index/scene mismatch '+t.id);}
   const minHeight=t.text.split('\n').length*t.fontSize*t.lineHeight;
   if(t.height+0.1<minHeight)problems.push('Text height too small '+t.id);
   if(t.angle)problems.push('Rotated text requires visual inspection '+t.id);
  }
  for(let i=0;i<ts.length;i++)for(let j=i+1;j<ts.length;j++){
   const a=ts[i],b=ts[j];
   if(Math.min(a.x+a.width,b.x+b.width)>Math.max(a.x,b.x)+0.1&&Math.min(a.y+a.height,b.y+b.height)>Math.max(a.y,b.y)+0.1)problems.push('Text overlap '+a.id+' / '+b.id);
  }
  for(const c of es.filter(e=>e.type==='rectangle'&&e.link))for(const t of ts.filter(t=>t.groupIds?.some(id=>c.groupIds?.includes(id)))){
   if(t.y<c.y+14||t.y+t.height>c.y+c.height-14||t.x<c.x||t.x+t.width>c.x+c.width)problems.push('Card overflow '+t.id);
  }
  for(const m of s.substring(0,s.indexOf('## Drawing')).matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)){
   const target=m[1].split('#')[0];if(target&&!fs.existsSync(path.resolve(root,target)))problems.push('Unresolved explicit path '+target);
  }
 }catch(e){problems.push(e.message);}
 errors+=problems.length;console.log(JSON.stringify({file:name,ok:!problems.length,problems}));
}
console.log(JSON.stringify({textElements:total,issues:errors,scope:'Stored geometry, parser consistency and explicit paths only; not a rendering test.'}));
process.exitCode=errors?1:0;
