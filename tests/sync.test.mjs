import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,access,mkdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {selectPair,parseDescription,createDrive,collect,build} from '../scripts/sync.mjs';

const folderType='application/vnd.google-apps.folder';
test('all three exact folder-based filenames are required; legacy names and unrelated stems do not qualify',()=>{
  const files=['Alpha_ru.md','Alpha_en.md','Alpha_banner.png'].map(name=>({name}));
  assert.equal(selectPair(files,'Alpha').en.name,'Alpha_en.md');
  for(const omitted of files)assert.equal(selectPair(files.filter(file=>file!==omitted),'Alpha'),null);
  assert.equal(selectPair(files,'Other'),null);
  assert.equal(selectPair(['Alpha.md','Alpha.png','Alpha.en.md'].map(name=>({name})),'Alpha'),null);
  assert.equal(selectPair([{name:'Alpha_ru.md',mimeType:folderType},...files.slice(1)],'Alpha'),null);
  assert.throws(()=>selectPair([...files,{name:'Alpha_banner.png'}],'Alpha'),/Ambiguous/);
});
test('UTF-8 titles and text survive; HTML remains text for safe browser rendering',()=>{
  assert.deepEqual(parseDescription(Buffer.from('\uFEFF# Мир\r\n\r\n<script>alert(1)</script>'),'Fallback'),{title:'Мир',description:'<script>alert(1)</script>'});
  assert.throws(()=>parseDescription(Buffer.from([0xff]),'Fallback'));
});
test('card descriptions render Markdown in both languages without activating raw HTML',async()=>{
  const png=Buffer.alloc(24);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
  png.writeUInt32BE(320,16);png.writeUInt32BE(160,20);
  const files=['_ru.md','_en.md','_banner.png'].map(suffix=>({name:'Story Portraits'+suffix}));
  const drive={
    list:async id=>id==='root'?[{id:'story',name:'Story Portraits',mimeType:folderType}]:files,
    download:async file=>file===files[2]?png:Buffer.from(file===files[0]
      ? '# Заголовок\n\n## Режимы\n\n- **Бой**\n- *Диалог*\n\n<script>alert(1)</script> [bad](javascript:alert(1))'
      : "Inspired by [Ginzzzu's Portraits & NPC Dock](https://foundryvtt.com/packages/ginzzzu-portraits).")
  };
  const {catalog}=await collect(drive,[{id:'modules',folder:'root'}]);
  const {title,descriptionHtml:{ru,en}}=catalog.categories[0].items[0];
  assert.equal(title.ru,'Заголовок');
  assert.match(ru,/<h2>Режимы<\/h2>/);
  assert.match(ru,/<ul>[\s\S]*<strong>Бой<\/strong>[\s\S]*<em>Диалог<\/em>/);
  assert.doesNotMatch(ru,/<h1>|<script|href="javascript:/);
  assert.match(en,/<a href="https:\/\/foundryvtt\.com\/packages\/ginzzzu-portraits" target="_blank" rel="noopener noreferrer">Ginzzzu's Portraits &amp; NPC Dock<\/a>/);
});
test('real underscore convention matches localized descriptions and a banner independently of folder tags',()=>{
  const files=['Chicago By Night_banner.png','Chicago By Night_ru.md','Chicago By Night_en.md','DESCRIPTION.md','ОПИСАНИЕ.md'].map(name=>({name}));
  const pair=selectPair(files,'[VTM] Chicago By Night');
  assert.equal(pair.md.name,'Chicago By Night_ru.md');
  assert.equal(pair.en.name,'Chicago By Night_en.md');
  assert.equal(pair.png.name,'Chicago By Night_banner.png');
  assert.equal(selectPair(files.filter(file=>file!==pair.md),'[VTM] Chicago By Night'),null);
});
test('all nested folders are searched, including children of already matched projects',async()=>{
  const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(320,16);png.writeUInt32BE(160,20);
  const folder=(id,name)=>({id,name,mimeType:folderType});
  const tree={root:[folder('setting','worldofdarkness')],setting:[folder('one','Sinful Creatures Hack v20'),folder('two','Angelic Names')],one:[{id:'ru1',name:'Sinful Creatures Hack v20_ru.md'},{id:'en1',name:'Sinful Creatures Hack v20_en.md'},{id:'png1',name:'Sinful Creatures Hack v20_banner.png'},folder('nested','[NPC] Nested')],two:[{id:'ru2',name:'Angelic Names_ru.md'},{id:'en2',name:'Angelic Names_en.md'},{id:'png2',name:'Angelic Names_banner.png'}],nested:[{id:'ru3',name:'Nested_ru.md'},{id:'en3',name:'Nested_en.md'},{id:'png3',name:'Nested_banner.png'}]};
  const visited=[];
  const drive={list:async id=>{visited.push(id);assert.ok(tree[id]);return tree[id];},download:async file=>file.id.startsWith('png')?png:Buffer.from(file.id.startsWith('en')?'English description':'Русское описание')};
  const result=await collect(drive,[{id:'modules',folder:'root'}]);
  assert.deepEqual(result.catalog.categories[0].items.map(x=>x.name).sort(),['Angelic Names','Sinful Creatures Hack v20','[NPC] Nested'].sort());
  assert.deepEqual(visited,['root','setting','one','nested','two']);
  assert.equal(result.catalog.categories[0].items.find(x=>x.id==='nested').title.en,'Nested');
  assert.equal(result.catalog.categories[0].items[0].description.en,'English description');
});
test('Drive listing follows pagination and keeps credentials out of request URLs',async()=>{
  const calls=[];
  const drive=createDrive('test-key',async(url,options)=>{
    calls.push(String(url));assert.equal(options.headers['X-Goog-Api-Key'],'test-key');assert.ok(!String(url).includes('test-key'));
    return new Response(JSON.stringify(calls.length===1?{files:[{id:'first'}],nextPageToken:'page2'}:{files:[{id:'second'}]}));
  });
  assert.deepEqual((await drive.list('folder')).map(x=>x.id),['first','second']);
  assert.ok(new URL(calls[1]).searchParams.get('pageToken')==='page2');
});
test('API errors do not log responses that might contain credentials',async()=>{
  const drive=createDrive('private-key',async()=>new Response('private-key',{status:403}));
  await assert.rejects(drive.list('folder'),error=>error.message.includes('HTTP 403')&&!error.message.includes('private-key'));
  assert.throws(()=>createDrive('1'),/real Google Drive API key/);
});
test('catalogue skips incomplete projects, preserves folder links, and downloads only metadata assets',async()=>{
  const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(320,16);png.writeUInt32BE(160,20);
  const calls=[];
  const drive={list:async id=>id==='root'?[
    {id:'project',name:'Alpha',mimeType:folderType,webViewLink:'https://drive.google.com/drive/folders/project?resourcekey=abc'},
    {id:'incomplete',name:'Beta',mimeType:folderType},
    {id:'archive',name:'files.zip',mimeType:'application/zip'}
  ]:id==='project'?[{id:'md',name:'Alpha_ru.md'},{id:'en',name:'Alpha_en.md'},{id:'png',name:'Alpha_banner.png'},{id:'zip',name:'Alpha.zip'}]:[{id:'partial',name:'Beta_ru.md'}],download:async file=>{calls.push(file.id);return file.id==='png'?png:Buffer.from(file.id==='en'?'# English\n\nEnglish text':'# Русский\n\nРусский текст');}};
  const result=await collect(drive,[{id:'systems',folder:'root'}]);
  assert.equal(result.catalog.categories[0].items.length,1);assert.equal(result.scanned,2);
  assert.equal(result.catalog.categories[0].items[0].title.en,'English');
  assert.match(result.catalog.categories[0].items[0].url,/resourcekey=abc/);
  assert.deepEqual(calls,['md','en','png']);assert.equal(result.banners[0].image,'assets/banners/project.png');
});
test('failed source reads leave output untouched',async()=>{
  const root=await mkdtemp(join(tmpdir(),'odt-sync-test-'));
  await assert.rejects(build({root,drive:{list:async()=>{throw Error('Drive unavailable');}}}),/Drive unavailable/);
  await assert.rejects(access(join(root,'dist')));
});

test('publishing changed scripts gives browsers a new asset URL',async()=>{
  const root=await mkdtemp(join(tmpdir(),'odt-cache-test-'));
  await mkdir(join(root,'assets'));await mkdir(join(root,'data'));
  for(const [file,body] of Object.entries({'index.html':'<link href="styles.css"><script src="app.js"></script>','app.js':'first','styles.css':'body{}','CNAME':'example.com','assets/logo.png':'logo','data/catalog.json':'{"categories":[]}'}))await writeFile(join(root,file),body);
  await build({root,offline:true});
  const before=await readFile(join(root,'dist/index.html'),'utf8');
  const script=before.match(/src="([^"]+)"/)[1];
  assert.match(script,/^app\.[a-f0-9]{12}\.js$/);
  assert.equal(await readFile(join(root,'dist',script),'utf8'),'first');
  await writeFile(join(root,'app.js'),'second');await build({root,offline:true});
  const after=await readFile(join(root,'dist/index.html'),'utf8');
  assert.notEqual(after.match(/src="([^"]+)"/)[1],script);
  assert.equal(after.match(/href="([^"]+)"/)[1],before.match(/href="([^"]+)"/)[1]);
});
