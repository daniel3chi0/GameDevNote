// Offline tests. All simulated vault writes remain in memory.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict'),Module=require('module');
const C=require('./core');const root=path.resolve(__dirname,'../../..');
let checks=0;function ok(v,msg){assert.ok(v,msg);checks++;}
const code=fs.readFileSync(path.join(root,'.obsidian/plugins/obsidian-excalidraw-plugin/main.js'),'utf8');
const a=code.indexOf('var Mr,Pr={exports:{}};function Lr()'),b=code.indexOf('var Nr=Lr(),Fr=Rr(Nr);',a);
assert.ok(a>=0&&b>a);const LZ=vm.runInNewContext(code.slice(a,b)+';Lr()',{},{timeout:1000});
const decode=s=>LZ.decompressFromBase64(s);
const maps=fs.readdirSync(path.join(root,C.MAP_DIR)).filter(n=>n.endsWith('.excalidraw.md')).map(n=>C.MAP_DIR+'/'+n);
for(const m of maps){const raw=fs.readFileSync(path.join(root,m),'utf8');const doc=C.parseDrawing(raw,decode);const saved=C.parseDrawing(C.serializeDrawing(doc),decode);ok(JSON.stringify(saved.scene)===JSON.stringify(doc.scene),'roundtrip scene');ok(JSON.stringify([...saved.entries])===JSON.stringify([...doc.entries]),'roundtrip text');}
ok(!C.eligible('Excalidraw/知识地图/基础版同步使用说明.md'),'ignore map docs');
ok(!C.eligible('.obsidian/x.md'),'ignore config');ok(!C.eligible('x/AGENTS.md'),'ignore nested rules');ok(C.eligible('AGENTS.md'),'existing root rules');
ok(C.suggest('Camera/new.md',maps)[0].includes('04-'),'camera rule');ok(C.suggest('Animations/LearnALSV4/new.md',maps).length===0,'ambiguous animations');
const ref=[{path:'Camera/old.md',map:maps[3],id:'abcd1234'}];
let plan=C.planChanges([{path:'Camera/new.md',hash:'h',nonempty:true}],ref,{'Camera/old.md':{hash:'h',nonempty:true}},{},maps);
ok(plan.length===1&&plan[0].type==='rename','unique hash rename');
plan=C.planChanges([{path:'Camera/new.md',hash:'x',nonempty:true}],ref,{}, {'Camera/old.md':'Camera/middle.md','Camera/middle.md':'Camera/new.md'},maps);
ok(plan[0].type==='rename','rename chain');
plan=C.planChanges([{path:'Camera/a.md',hash:'h'},{path:'Camera/b.md',hash:'h'}],ref,{'Camera/old.md':{hash:'h',nonempty:true}},{},maps);
ok(plan[0].type==='missing'&&!plan[0].selected,'ambiguous rename requires manual choice');
plan=C.planChanges([{path:'Camera/new.md',hash:'empty'}],ref,{'Camera/old.md':{hash:'empty',nonempty:false}},{},maps);
ok(plan[0].type==='missing','empty notes never hash matched');
ok(C.planChanges([],ref.map(r=>({...r,missing:true})),{},{},maps).length===0,'deleted acknowledgements idempotent');
ok(C.planChanges([{path:'Camera/old.md'}],ref.map(r=>({...r,missing:true})),{},{},maps)[0].type==='restore','restored source');
const d=C.parseDrawing(fs.readFileSync(path.join(root,maps[3]),'utf8'),decode),before=JSON.stringify(d.scene.elements);
const old='Camera/Unreal默认相机系统.md',renamed='Camera/新的默认相机.md';
C.renameInDrawing(d,old,renamed,()=>null,maps[3]);
ok(JSON.stringify(d.scene.elements.map(e=>[e.id,e.x,e.y,e.width,e.height]))===JSON.stringify(JSON.parse(before).map(e=>[e.id,e.x,e.y,e.width,e.height])),'rename preserves geometry');
ok(C.serializeDrawing(d).includes('[['+renamed),'renamed links');
const literal=C.clone(d);literal.entries=new Map(d.entries);const literalId=[...literal.entries.keys()][0];literal.entries.set(literalId,'literal $& $1 text');
ok(C.parseDrawing(C.serializeDrawing(literal),decode).entries.get(literalId)==='literal $& $1 text','replacement dollar sequences preserved');
let seq=0;class FakeEA{
 constructor(){this.style={fontSize:20,fontFamily:2};this.elementsDict={};}reset(){this.elementsDict={};}
 add(type,x,y,w,h,text){const id=(++seq).toString(36).padStart(8,'z');this.elementsDict[id]={id,type,x,y,width:w,height:h,angle:0,groupIds:[],strokeColor:'#000',strokeStyle:'solid',version:1,versionNonce:1,text,originalText:text,fontSize:this.style.fontSize,lineHeight:1.35};return id;}
 addText(x,y,s,f){let lines=[],line='',width=0;for(const ch of s){const w=ch.charCodeAt(0)>255?this.style.fontSize:this.style.fontSize*.6;if(ch==='\n'||width+w>f.width){lines.push(line);line='';width=0;if(ch==='\n')continue;}line+=ch;width+=w;}lines.push(line);return this.add('text',x,y,f.width,lines.length*this.style.fontSize*1.35,lines.join('\n'));}
 addRect(x,y,w,h){return this.add('rectangle',x,y,w,h);}
 getElement(id){return this.elementsDict[id];}addToGroup(ids){const g='g'+seq;for(const id of ids)this.elementsDict[id].groupIds=[g];}decompressFromBase64(s){return decode(s);}destroy(){}
}
class TFile{constructor(p){this.path=p;this.name=p.split('/').pop();}}
const originalLoad=Module._load;Module._load=function(id,...rest){if(id==='obsidian')return {Plugin:class{},Modal:class{},Notice:class{},Setting:class{},PluginSettingTab:class{},TFile,normalizePath:s=>s.replace(/\\/g,'/')};return originalLoad.call(this,id,...rest);};
const Plugin=require('./main');Module._load=originalLoad;
function mock(){const p=new Plugin();const files=new Map();for(const m of maps)files.set(m,fs.readFileSync(path.join(root,m),'utf8'));const dirs=new Set();p.data={schema:1,notes:{},moves:{},history:[]};p.manifest={dir:'.obsidian/plugins/knowledge-map-sync'};p.busy=false;p.persist=async()=>{};p.ea=()=>new FakeEA();let opens=new Set();p.openPaths=()=>opens;p.resolve=s=>files.has(s)?s:null;
 p.app={vault:{getMarkdownFiles:()=>[...files.keys()].filter(s=>s.endsWith('.md')).map(s=>new TFile(s)),getAbstractFileByPath:p=>files.has(p)?new TFile(p):null,read:async f=>{if(!f)throw Error('Missing file');return files.get(f.path);},process:async(f,fn)=>{files.set(f.path,fn(files.get(f.path)));},adapter:{exists:async p=>dirs.has(p)||files.has(p),mkdir:async p=>dirs.add(p),write:async(p,s)=>files.set(p,s)}},workspace:{iterateAllLeaves:fn=>{for(const path of opens)fn({view:{file:{path}}});}}};
 return {p,files,opens};}
(async()=>{
 let {p,files,opens}=mock();files.set('Camera/新相机说明.md','new');let scan=await p.scan();let item=scan.changes.find(c=>c.path==='Camera/新相机说明.md');ok(item?.selected,'new auto suggestion');for(const i of scan.changes)i.selected=i===item;
 const target=item.targets[0],original=files.get(target);opens.add(target);await assert.rejects(()=>p.apply(scan),/关闭/);checks++;ok(files.get(target)===original,'open view unchanged');opens.clear();
 files.set('Camera/新相机说明.md','modified');await assert.rejects(()=>p.apply(scan),/更新/);checks++;files.set('Camera/新相机说明.md','new');
 await p.apply(scan);const updated=C.parseDrawing(files.get(target),decode);const oldScene=C.parseDrawing(original,decode).scene;ok(JSON.stringify(updated.scene.elements.slice(0,oldScene.elements.length))===JSON.stringify(oldScene.elements),'old elements byte-equivalent');
 ok([...files.keys()].some(p=>p.includes('/backups/')),'backup created');scan=await p.scan();ok(!scan.changes.some(c=>c.path==='Camera/新相机说明.md'),'no duplicate on second sync');
 files.set('Camera/改名后.md',files.get('Camera/新相机说明.md'));files.delete('Camera/新相机说明.md');p.data.moves['Camera/新相机说明.md']='Camera/改名后.md';scan=await p.scan();for(const i of scan.changes)i.selected=i.type==='rename'&&i.path==='Camera/改名后.md';await p.apply(scan);ok(files.get(target).includes('Camera/改名后.md'),'rename applied');
 files.delete('Camera/改名后.md');scan=await p.scan();for(const i of scan.changes)i.selected=i.type==='missing'&&i.old==='Camera/改名后.md';await p.apply(scan);scan=await p.scan();ok(!scan.changes.some(i=>i.old==='Camera/改名后.md'),'missing marked only once');
 files.set('Camera/改名后.md','back');scan=await p.scan();for(const i of scan.changes)i.selected=i.type==='restore'&&i.path==='Camera/改名后.md';await p.apply(scan);ok(!(await p.scan()).changes.some(i=>i.type==='restore'),'restore idempotent');
 let d=C.parseDrawing(files.get(target),decode),prior=C.clone(d);const ids=p.buildCard(new FakeEA(),d,'Camera/长.md','这是一个非常长的中文标题'.repeat(12),'长描述'.repeat(60));C.validateAppend(prior,d,ids);checks++;
 ok(d.scene.elements.slice(-3)[0].height>150,'long title grows card');
 // Simulated failure on second write must roll back first, not touch newer edits.
 ({p,files}=mock());files.set('Camera/a.md','a');files.set('GAS相关/b.md','b');scan=await p.scan();for(const i of scan.changes)i.selected=i.type==='add';
 const snapshots=new Map(maps.map(m=>[m,files.get(m)]));let writes=0;const process=p.app.vault.process;
 p.app.vault.process=async(f,fn)=>{if(++writes===2)throw Error('simulated write failure');return process(f,fn);};
 await assert.rejects(()=>p.apply(scan),/simulated write failure/);checks++;
 ok(maps.every(m=>files.get(m)===snapshots.get(m)),'rollback after partial write');
 console.log(JSON.stringify({checksPassed:checks,realMapsRoundTripped:maps.length,writes:'mock memory only',livePluginTest:false}));
})().catch(e=>{console.error(e);process.exitCode=1;});
