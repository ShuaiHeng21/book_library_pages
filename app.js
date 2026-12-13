import {BookScanner} from './scanner.js?v=20261022-camera';
import {canonicalISBN,lookupISBN,lookupSources} from './isbn.js?v=20261021-catalog';
import {AUTH_API_URL} from './config.js?v=20261021-catalog';
import {REPOSITORY,reconcile} from './github.js';
import {SyncService,backendOrigin,checkConnection} from './sync-client.js?v=20261021-catalog';
import {KEY,MAX_BOOKS,normalizeBook,parseBackup,mergeBooks,makeCSV} from './model.js?v=20261213-storage';
import {openLibraryStorage} from './library-storage.js?v=20261213-save-fix';
const $=s=>document.querySelector(s);let books=[],editingId=null,cover='',pendingImport=[],toastTimer,storageBroken=false,syncBusy=false,syncBase=[],syncTimer,auth=null,apiURL='';
let libraryStorage,libraryRecord,libraryChannel,storageBusy=true;
const names={all:'全部藏书',在读:'正在阅读',未读:'待读清单',已读:'已经读完',暂停:'暂时搁置',弃读:'不再继续'};
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),4500);}

function readLibraryData(value){
 const data=typeof value==='string'?JSON.parse(value):value;
 const current=parseBackup(data);
 const base=data.syncBase?(data.syncBase===data.books?current:parseBackup(data.syncBase)):[];
 books=current;
 syncBase=base;
}
async function initializeLibrary(){
 try{
  libraryStorage=await openLibraryStorage();
  libraryRecord=await libraryStorage.initialize(()=>localStorage.getItem(KEY));
  if(libraryRecord)readLibraryData(libraryRecord.data);
 }catch{
  storageBroken=true;
  if(!libraryRecord){
   try{const legacy=localStorage.getItem(KEY);if(legacy!==null)readLibraryData(legacy);}catch{}
  }
  toast('本地书库读取失败。可先导出原始数据，或从备份恢复。');
 }finally{
  storageBusy=false;
 }
 try{
  libraryChannel=new BroadcastChannel('shuye.book-library');
  libraryChannel.onmessage=()=>refreshLibrary();
 }catch{}
 render();
}
async function refreshLibrary(){
 if(!libraryStorage||storageBusy||syncBusy)return;
 try{
  const record=await libraryStorage.read();
  if(storageBusy||syncBusy||!record||record.revision<=(libraryRecord?.revision??0))return;
  libraryRecord=record;
  readLibraryData(record.data);
  storageBroken=false;
  render();
  if($('#editor').open)$('#editor').close();
  toast('书库已随另一个标签页更新');
 }catch{
  storageBroken=true;
  toast('本地书库读取失败。可先导出原始数据，或从备份恢复。');
 }
}
async function storeLibrary(next,base){
 if(next.length>MAX_BOOKS||base.length>MAX_BOOKS)throw Error(`书库最多保存 ${MAX_BOOKS} 本书。`);
 if(!libraryStorage)throw Error('浏览器的本地书库存储不可用，请先导出备份。');
 try{
  libraryRecord=await libraryStorage.save({version:1,books:next,syncBase:base},libraryRecord?.revision??0);
 }catch(error){
  if(error.code==='library_changed'||error.code==='storage_timeout')throw error;
  throw Error(error.name==='QuotaExceededError'?'浏览器的书库存储空间不足，请先导出备份。':'浏览器无法保存书库，请先导出备份。',{cause:error});
 }
 books=next;
 syncBase=base;
 storageBroken=false;
 libraryChannel?.postMessage(libraryRecord.revision);
 render();
}
async function persist(next){
 if(syncBusy||storageBusy){toast('书库正在处理数据，请稍候再保存修改');return false;}
 storageBusy=true;
 const saveButton=$('#book-form button[type="submit"]');
 saveButton.disabled=true;
 saveButton.textContent='正在保存…';
 try{
  await storeLibrary(next,syncBase);
  setSyncStatus(auth?'本地已保存 · 等待同步':'本地已保存 · 尚未连接 GitHub');
  if(auth){clearTimeout(syncTimer);syncTimer=setTimeout(()=>syncLibrary(),1200);}
  return true;
 }catch(error){
  setSyncStatus('本地保存失败 · '+error.message);
  toast(error.message);
  return false;
 }finally{
  storageBusy=false;
  saveButton.disabled=false;
  saveButton.textContent='保存书籍';
  void refreshLibrary();
 }
}
function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;}
function setStat(id,n){const node=$(id);node.replaceChildren(document.createTextNode(n),el('small','', '本'));}
function render(){
 const reading=books.filter(b=>b.status==='在读').length,done=books.filter(b=>b.status==='已读').length;setStat('#stat-total',books.length);setStat('#stat-reading',reading);setStat('#stat-done',done);$('#nav-total').textContent=books.length;$('#nav-reading').textContent=reading;
 const status=$('#status-filter').value,q=$('#search').value.trim().toLocaleLowerCase();let shown=books.filter(b=>(status==='all'||b.status===status)&&[b.title,b.author,b.isbn,b.tags,b.publisher,b.location].some(s=>s.toLocaleLowerCase().includes(q)));
 const sort=$('#sort').value;shown.sort((a,b)=>sort==='title'?a.title.localeCompare(b.title,'zh-CN'):sort==='author'?a.author.localeCompare(b.author,'zh-CN'):Date.parse(b[sort==='updated'?'updatedAt':'createdAt'])-Date.parse(a[sort==='updated'?'updatedAt':'createdAt']));
 $('#section-title').replaceChildren(document.createTextNode(names[status]+' '),el('span','',shown.length));$('#crumb').textContent=names[status];$('#page-title').replaceChildren(document.createTextNode(status==='all'?'我的书库':names[status]),el('span','','。'));
 document.querySelectorAll('[data-status]').forEach(n=>n.classList.toggle('active',n.dataset.status===status));$('#books').replaceChildren(...shown.map(card));$('#empty').hidden=books.length>0;$('#no-results').hidden=books.length===0||shown.length>0;$('#footer-count').textContent=`共 ${books.length} 本藏书${shown.length!==books.length?' · 当前显示 '+shown.length+' 本':''}`;
 $('#backup-info').textContent=`当前书库：${books.length} 本书。清除浏览器数据、更换浏览器或设备后，需要用 JSON 备份恢复。`;
}
function card(book){const node=el('button','book-card');node.type='button';node.setAttribute('aria-label','查看或编辑：'+book.title);const c=el('div','cover');if(book.cover){const img=el('img');img.src=book.cover;img.alt=book.title+'封面';img.loading='lazy';c.append(img);}else{const design=el('div','generated-cover');let hash=0;for(const char of book.title)hash=(hash+char.charCodeAt(0))%5;design.style.setProperty('--cover-color',['#526b53','#8a7259','#637b83','#8b716e','#6b6c83'][hash]);design.append(el('strong','',book.title),el('span','',book.author||'我的藏书'));c.append(design);}
 const info=el('div','book-info'),meta=el('div','book-meta'),badge=el('span','badge'+(book.status==='在读'?' reading':book.status==='已读'?' done':''),book.status);meta.append(badge,el('span','location',book.status==='在读'?`已读 ${book.progress}%`:book.location||'尚未设置位置'));info.append(el('strong','book-title',book.title),el('p','book-author',book.author||'作者未填写'),meta);if(book.status==='在读'){const p=el('div','progress'),fill=el('span');fill.style.width=book.progress+'%';p.append(fill);info.append(p);}node.append(c,info);node.onclick=()=>openEditor(book);return node;}
function selectStatus(status){$('#status-filter').value=status;render();}
document.querySelectorAll('[data-status]').forEach(n=>n.onclick=()=>selectStatus(n.dataset.status));document.querySelectorAll('[data-stat]').forEach(n=>n.onclick=()=>selectStatus(n.dataset.stat));$('#status-filter').onchange=render;$('#sort').onchange=render;$('#search').oninput=render;$('#reset-filters').onclick=()=>{$('#search').value='';selectStatus('all');};$('#view-toggle').onclick=()=>{const list=$('#books').classList.toggle('list');$('#view-toggle').textContent=list?'▦':'☷';$('#view-toggle').setAttribute('aria-label',list?'切换网格视图':'切换列表视图');$('#view-toggle').title=list?'切换网格视图':'切换列表视图';};
function updateCover(){const preview=$('#cover-preview');preview.replaceChildren();if(cover){const img=el('img');img.src=cover;img.alt='书籍封面预览';preview.append(img);}else{const span=el('span','','＋');span.append(el('small','','上传封面'));preview.append(span);}$('#remove-cover').hidden=!cover;}
function openEditor(book){if(syncBusy||storageBusy){toast('书库正在处理数据，请稍候再编辑');return;}if(storageBroken){toast('原始数据读取失败，请先在备份与迁移中导出原始数据，再导入备份恢复。');return;}editingId=book?.id||null;cover=book?.cover||'';const form=$('#book-form');form.reset();for(const name of ['title','author','isbn','publisher','location','tags','notes','status','progress','source','sourceUrl','fetchedAt'])form.elements[name].value=book?.[name]??(name==='status'?'未读':name==='progress'?0:'');$('#editor-title').textContent=book?'书籍详情 / 编辑':'添加一本书';$('#book-source-note').hidden=!book?.source;$('#book-source-note').textContent=book?.source?'书目信息来源：'+book.source+'；请核对版本。':'';$('#delete-book').hidden=!editingId;$('#cover-input').value='';updateCover();$('#editor').showModal();}
$('#add-book').onclick=()=>openEditor();$('#empty-add').onclick=()=>openEditor();document.querySelectorAll('[data-close]').forEach(n=>n.onclick=()=>$('#'+n.dataset.close).close());document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}}));
$('#book-form').elements.status.onchange=e=>{if(e.target.value==='已读')$('#book-form').elements.progress.value=100;};
let coverBusy=false;
async function compressCover(file){
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d');
  let longestSide=600;
  for(;;){
   const scale=Math.min(1,longestSide/Math.max(bitmap.width,bitmap.height));
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));
   canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   ctx.fillStyle='#ffffff';
   ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
   for(const quality of [.8,.7,.6,.5]){
    const compressed=canvas.toDataURL('image/jpeg',quality);
    // Include the base64 overhead in the 100 KB storage budget.
    if(compressed.startsWith('data:image/jpeg;base64,')&&compressed.length<100000)return compressed;
   }
   if(longestSide<=150)throw Error('无法将图片压缩至 100 KB 以下，请换一张图片');
   longestSide=Math.max(150,Math.floor(longestSide*.8));
  }
 }finally{
  bitmap.close();
 }
}
$('#cover-input').onchange=async e=>{
 const file=e.target.files[0];
 if(!file)return;
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024){
  toast('请选择 5 MiB 以内的 JPG、PNG 或 WebP 图片');
  return;
 }
 coverBusy=true;
 try{
  cover=await compressCover(file);
  updateCover();
 }catch(error){
  toast(error.message||'无法读取这张图片，请换一张试试');
 }finally{
  coverBusy=false;
 }
};
$('#remove-cover').onclick=()=>{cover='';$('#cover-input').value='';updateCover();};
$('#book-form').onsubmit=async e=>{e.preventDefault();if(coverBusy){toast('正在处理封面，请稍候再保存');return;}try{const raw=Object.fromEntries(new FormData(e.target));raw.progress=Number(raw.progress);raw.cover=cover;const old=books.find(b=>b.id===editingId);if(old)Object.assign(raw,{id:old.id,createdAt:old.createdAt});raw.updatedAt=new Date().toISOString();const book=normalizeBook(raw);if(await persist(old?books.map(b=>b.id===book.id?book:b):[...books,book])){$('#editor').close();toast(old?'书籍信息已更新':'书籍已加入你的书库');}}catch(error){toast(error.message);}};
function confirmAction(title,message,action,label='确认删除'){
 const button=$('#confirm-action');
 $('#confirm-title').textContent=title;
 $('#confirm-message').textContent=message;
 button.textContent=label;
 button.onclick=async()=>{
  button.disabled=true;
  try{if(await action()!==false)$('#confirm-dialog').close();}
  finally{button.disabled=false;}
 };
 $('#confirm-dialog').showModal();
}
$('#delete-book').onclick=()=>{const b=books.find(b=>b.id===editingId);if(!b)return;confirmAction('删除书籍？',`确定删除《${b.title}》及其阅读记录吗？`,async()=>{if(!await persist(books.filter(x=>x.id!==b.id)))return false;$('#editor').close();toast('书籍已删除');});};
function openBackup(){render();$('#backup').showModal();}$('#backup-nav').onclick=openBackup;$('#export-button').onclick=openBackup;
function download(content,type,name){const url=URL.createObjectURL(new Blob([content],{type}));const a=el('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function stamp(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
$('#export-json').onclick=()=>{if(storageBusy){toast('书库正在处理数据，请稍候再导出');return;}if(storageBroken){let data;try{data=libraryRecord?.data??localStorage.getItem(KEY);}catch{toast('浏览器存储无法访问');return;}if(data!==null){const raw=typeof data==='string'?data:JSON.stringify(data);download(raw,'application/json','书页-原始数据-'+stamp()+'.json');}return;}download(JSON.stringify({app:'shuye',version:1,exportedAt:new Date().toISOString(),books},null,2),'application/json','书页-完整备份-'+stamp()+'.json');toast('已生成 JSON 备份，请保存到安全的位置');};$('#export-csv').onclick=()=>{if(storageBusy||storageBroken){toast('书库正在处理数据或需要恢复，请稍候再导出');return;}download(makeCSV(books),'text/csv;charset=utf-8','书页-藏书清单-'+stamp()+'.csv');toast('已生成 CSV 藏书清单');};
function pickImport(){if(storageBusy){toast('书库正在处理数据，请稍候再导入');return;}$('#import-file').value='';$('#import-file').click();}['#import-button','#empty-import','#backup-import'].forEach(id=>$(id).onclick=pickImport);
$('#import-file').onchange=async e=>{const file=e.target.files[0];if(!file)return;if(file.size>25*1024*1024){toast('备份文件最大支持 25 MB');return;}try{pendingImport=parseBackup(JSON.parse(await file.text()));$('#import-summary').textContent=`备份中有 ${pendingImport.length} 本书，当前书库有 ${books.length} 本书。请选择导入方式。`;document.querySelector('[name="import-mode"][value="merge"]').checked=!storageBroken;document.querySelector('[name="import-mode"][value="replace"]').checked=storageBroken;document.querySelector('[name="import-mode"][value="merge"]').disabled=storageBroken;$('#import-dialog').showModal();}catch(error){toast(error instanceof SyntaxError?'文件不是有效的 JSON，现有书库未更改':error.message);}};
$('#confirm-import').onclick=()=>{const replace=document.querySelector('[name="import-mode"]:checked').value==='replace';const incoming=pendingImport;const apply=async()=>{if(!await persist(replace?incoming:mergeBooks(books,incoming)))return false;$('#import-dialog').close();if($('#backup').open)$('#backup').close();toast(`已导入 ${incoming.length} 本书`);pendingImport=[];};if(replace)confirmAction('替换当前书库？','当前书库将被备份内容替换，请确认已经保存所需的旧数据。',apply,'确认替换');else void apply();};
window.addEventListener('focus',refreshLibrary);

const SESSION_KEY='shuye.github-session.v1',API_KEY='shuye.github-api.v1',FLOW_KEY='shuye.github-flow.v1';
function setSyncStatus(message){$('#sync-status').textContent=message;$('#sync-label').textContent=message;}
function saveAuth(value){auth=value;if(value)sessionStorage.setItem(SESSION_KEY,JSON.stringify(value));else sessionStorage.removeItem(SESSION_KEY);updateSyncUI();}
function updateSyncUI(){$('#github-login').hidden=!!auth;$('#github-login').disabled=!apiURL;$('#sync-now').hidden=!auth;$('#github-logout').hidden=!auth;$('#backend-url').value=apiURL;$('#backend-settings').hidden=!!auth;$('#sync-endpoint').textContent=apiURL?'当前后端：'+apiURL:'尚未配置后端';}
function service(){return new SyncService(apiURL,auth.token);}
function bytesToken(){return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');}
$('#sync-open').onclick=()=>{updateSyncUI();$('#sync-dialog').showModal();};
$('#save-backend').onclick=()=>{try{apiURL=backendOrigin($('#backend-url').value.trim());localStorage.setItem(API_KEY,apiURL);saveAuth(null);setSyncStatus('后端地址已保存 · 请使用 GitHub 登录');}catch(e){toast(e.message);}};
$('#github-login').onclick=()=>{try{if(!apiURL)throw Error('请先配置授权后端地址');const flow=bytesToken();sessionStorage.setItem(FLOW_KEY,flow);const url=new URL(apiURL+'/auth/start');url.search=new URLSearchParams({return_to:location.origin+location.pathname,flow}).toString();location.assign(url.href);}catch(e){toast(e.message);}};
$('#github-logout').onclick=()=>{if(syncBusy){toast('正在同步，请稍候再退出');return;}saveAuth(null);clearTimeout(syncTimer);setSyncStatus('已退出 GitHub · 本地书库保留');};
$('#sync-now').onclick=()=>syncLibrary();
$('#check-connection').onclick=async()=>{const button=$('#check-connection');button.disabled=true;$('#connection-result').textContent='正在检查后端和跨域 API…';try{if(!apiURL)throw Error('请先设置后端地址');const result=await checkConnection(apiURL);$('#connection-result').textContent='连接正常：健康检查 HTTP '+result.health+'；跨域接口已正确拒绝测试会话（HTTP '+result.cors+'）。'+(auth?'请点击立即同步重试。':'请点击使用 GitHub 登录。');}catch(error){$('#connection-result').textContent=error.message;}finally{button.disabled=false;}};
async function chooseConflicts(conflicts){const list=$('#conflict-list');list.replaceChildren();conflicts.forEach((conflict,index)=>{const box=el('section','conflict-card');box.append(el('strong','',conflict.local?.title||conflict.remote?.title||conflict.base.title));['local','remote'].forEach(side=>{const label=el('label','radio-row'),input=el('input');input.type='radio';input.name='conflict-'+index;input.value=side;const value=conflict[side],text=el('span');text.append(el('strong','',side==='local'?'本设备版本':'GitHub 云端版本'),el('small','',value?`${value.title} · ${value.status} · ${value.progress}%`:'已删除此书'));if(value){const details=el('details');details.append(el('summary','','查看完整信息'),el('pre','',JSON.stringify({...value,cover:value.cover?'[已保存封面]':''},null,2)));text.append(details);}label.append(input,text);box.append(label);});list.append(box);});
 return new Promise(resolve=>{const dialog=$('#conflicts-dialog');const onClose=()=>{dialog.removeEventListener('close',onClose);resolve(null);};dialog.addEventListener('close',onClose);$('#resolve-conflicts').onclick=()=>{const resolutions=Object.create(null);for(let i=0;i<conflicts.length;i++){const checked=document.querySelector('[name="conflict-'+i+'"]:checked');if(!checked){toast('请为每本冲突书籍选择一个版本');return;}resolutions[conflicts[i].id]=checked.value;}dialog.removeEventListener('close',onClose);dialog.close();resolve(resolutions);};dialog.showModal();});
}
async function syncLibrary(){
 if(!auth||syncBusy)return;
 if(storageBusy){setSyncStatus('本地保存完成后请点击立即同步');return;}
 if(storageBroken){setSyncStatus('同步未完成 · 本地数据读取异常');toast('本地数据读取异常，请先备份和恢复后再同步');return;}
 if($('#editor').open||$('#scan-dialog').open){setSyncStatus('编辑完成后请点击立即同步');return;}
 syncBusy=true;
 $('#sync-now').disabled=true;
 setSyncStatus('正在与 GitHub 同步…');
 let cloudSaved=false;
 try{
  const api=service();
  const remote=await api.read();
  remote.books=parseBackup(remote.books);
  let result=reconcile(syncBase,books,remote.books);
  if(result.conflicts.length){
   setSyncStatus('发现修改冲突 · 请确认版本');
   const resolutions=await chooseConflicts(result.conflicts);
   if(!resolutions){setSyncStatus('同步已取消 · 本地数据保留');return;}
   result=reconcile(syncBase,books,remote.books,resolutions);
  }
  if(JSON.stringify(result.books)!==JSON.stringify(remote.books)){
   // Save the merged edits with the last known remote version so a failed upload can be retried.
   await storeLibrary(result.books,remote.books);
   await api.write(result.books,remote.sha);
   cloudSaved=true;
  }
  await storeLibrary(result.books,result.books);
  setSyncStatus('GitHub 已同步 · '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}));
 }catch(error){
  if(error.status===401)saveAuth(null);
  const message=(cloudSaved?'云端已保存 · ':'')+error.message;
  setSyncStatus('同步未完成 · '+message);
  toast(message);
 }finally{
  syncBusy=false;
  $('#sync-now').disabled=false;
  void refreshLibrary();
 }
}
async function initializeSync(){try{apiURL=localStorage.getItem(API_KEY)||AUTH_API_URL;if(apiURL==='https://shuai-lib.workers.dev'){apiURL=AUTH_API_URL;localStorage.setItem(API_KEY,apiURL);}if(apiURL)apiURL=backendOrigin(apiURL);const fragment=new URLSearchParams(location.hash.slice(1));if(fragment.has('shuye_session')){const token=fragment.get('shuye_session'),flow=fragment.get('flow'),expected=sessionStorage.getItem(FLOW_KEY);history.replaceState(null,'',location.pathname+location.search);sessionStorage.removeItem(FLOW_KEY);if(!expected||flow!==expected)throw Object.assign(Error('登录返回验证失败，请重新点击 GitHub 登录'),{code:'invalid_login_callback'});saveAuth({token});}
 if(!auth){const stored=sessionStorage.getItem(SESSION_KEY);if(stored)auth=JSON.parse(stored);}updateSyncUI();if(!apiURL){setSyncStatus('GitHub 同步 · 待配置后端');return;}if(auth){const info=await service().info();setSyncStatus('已登录 '+info.login+' · 准备同步');await syncLibrary();}else setSyncStatus('GitHub 同步 · 尚未登录');
 }catch(e){if(e.status===401||e.code==='invalid_login_callback'||e instanceof SyntaxError){try{saveAuth(null);}catch{auth=null;}}setSyncStatus('GitHub 同步 · '+e.message);updateSyncUI();}}
window.addEventListener('online',()=>{if(auth)syncLibrary();});

let scanResult=null,lookupController=null,scanOperation=0,catalogBooks=[];
const scanStatus=message=>{$('#scan-status').textContent=message;};
const scanner=new BookScanner($('#scan-video'),isbn=>{$('#scan-isbn').value=isbn;queryScannedBook();},scanStatus);
function cancelScanWork(){scanOperation++;lookupController?.abort();lookupController=null;scanner.stop();$('#lookup-isbn').disabled=false;}
function resetScanResult(){scanResult=null;catalogBooks=[];$('#catalog-status').textContent='';$('#catalog-links').replaceChildren();$('#catalog-choice-label').hidden=true;$('#scan-result').hidden=true;$('#use-scan').hidden=true;$('#manual-scan').hidden=true;$('#scan-duplicate').hidden=true;}
$('#scan-book').onclick=()=>{if(syncBusy||storageBusy||storageBroken){toast('请先完成同步或恢复本地数据，再添加书籍');return;}cancelScanWork();resetScanResult();$('#scan-isbn').value='';$('#scan-photo').value='';scanStatus('正在准备摄像头；也可拍照或输入 ISBN。');$('#scan-dialog').showModal();scanner.start();};
$('#scan-dialog').addEventListener('close',cancelScanWork);
$('#start-camera').onclick=()=>{cancelScanWork();resetScanResult();scanner.start();};
$('#stop-camera').onclick=()=>{scanner.stop();scanStatus('摄像头已停止，可拍照或输入 ISBN 查询。');};
$('#scan-photo-button').onclick=()=>{cancelScanWork();$('#scan-photo').value='';$('#scan-photo').click();};
$('#scan-gallery-button').onclick=()=>{cancelScanWork();$('#scan-gallery').value='';$('#scan-gallery').click();};
$('#scan-gallery').onchange=$('#scan-photo').onchange=async e=>{const file=e.target.files[0];if(!file)return;cancelScanWork();resetScanResult();const operation=scanOperation;scanStatus('正在识别照片中的条形码…');try{const isbn=await scanner.photo(file);if(operation!==scanOperation||!$('#scan-dialog').open)return;if(isbn){$('#scan-isbn').value=isbn;await queryScannedBook();}}catch(error){if(operation===scanOperation)scanStatus(error.message);}};
$('#scan-isbn').oninput=()=>{cancelScanWork();resetScanResult();scanStatus('输入 ISBN 后点击查询书籍。');};
$('#isbn-form').onsubmit=e=>{e.preventDefault();queryScannedBook();};
async function queryScannedBook(){cancelScanWork();resetScanResult();const isbn=canonicalISBN($('#scan-isbn').value);if(!isbn){scanStatus('ISBN 格式或校验位不正确，请检查条形码下方的数字。');return;}$('#scan-isbn').value=isbn;const duplicate=books.find(book=>canonicalISBN(book.isbn)===isbn);if(duplicate){$('#scan-duplicate').textContent='书库中已有《'+duplicate.title+'》，请确认是否需要再添加一本。';$('#scan-duplicate').hidden=false;}
 const operation=scanOperation,controller=new AbortController();lookupController=controller;const timeout=setTimeout(()=>controller.abort(),20000);$('#lookup-isbn').disabled=true;$('#manual-scan').hidden=false;scanStatus('已识别 ISBN '+isbn+'，正在查询书目来源…');
 try{let data;if(apiURL){data=await lookupSources(isbn,{backend:apiURL,source:$('#catalog-source').value,session:auth?.token,signal:controller.signal});}else{const found=await lookupISBN(isbn,{signal:controller.signal});data={results:found?[{...found,source:'Open Library',sourceUrl:'https://openlibrary.org/isbn/'+isbn,fetchedAt:new Date().toISOString()}]:[],providers:[{name:'Open Library',status:found?'found':'empty'}],links:[]};}
 if(operation!==scanOperation||!$('#scan-dialog').open)return;
 const states={found:'已找到',empty:'未收录',unavailable:'暂不可用',not_configured:'待配置',login_required:'请先登录'};
 $('#catalog-status').textContent=data.providers.map(p=>p.name+'：'+(states[p.status]||p.status)+(p.detail?'（'+p.detail+'）':'')).join('；');
 for(const link of data.links||[]){try{const url=new URL(link.url);if(url.protocol!=='https:'||!['book.douban.com','books.google.com'].includes(url.hostname))continue;const a=el('a','', '打开'+link.name+'核对 ↗');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';$('#catalog-links').append(a);}catch{}}
 catalogBooks=data.results;const choices=$('#catalog-choice');choices.replaceChildren(...catalogBooks.map((book,i)=>{const option=el('option','',book.source+' · '+book.title);option.value=String(i);return option;}));$('#catalog-choice-label').hidden=catalogBooks.length<2;
 if(!catalogBooks.length){const unavailable=data.providers.some(p=>['unavailable','not_configured','login_required'].includes(p.status));scanStatus(unavailable?'本次未获得书目信息，部分来源不可用。可切换来源、打开豆瓣核对，或保留 ISBN 手动补充。':'所选来源没有收录此 ISBN，可切换来源或手动补充。');return;}
 showCatalogBook(0);
 }catch(error){if(operation===scanOperation)scanStatus(error.name==='AbortError'?'查询超时，请检查网络后重试，或保留 ISBN 手动补充。':'暂时无法查询数据库，请检查网络后重试，或保留 ISBN 手动补充。');}finally{clearTimeout(timeout);if(operation===scanOperation){$('#lookup-isbn').disabled=false;lookupController=null;}}
}
function showCatalogBook(index){const found=catalogBooks[index];if(!found)return;scanResult=found;const details=$('#scan-details');details.replaceChildren();for(const [label,value] of [['书名',found.title],['作者',found.author||'未收录'],['出版社',found.publisher||'未收录'],['ISBN',found.isbn],['来源',found.source]])details.append(el('dt','',label),el('dd','',value));$('#catalog-attribution').textContent='信息来源：'+found.source+'。请核对版本；下一步可修改、上传封面并选择阅读状态。';$('#scan-result').hidden=false;$('#use-scan').hidden=false;scanStatus('已找到 '+catalogBooks.length+' 条来源结果，请核对后继续录入。');}
$('#catalog-choice').onchange=()=>showCatalogBook(Number($('#catalog-choice').value));
$('#catalog-source').onchange=()=>{cancelScanWork();resetScanResult();scanStatus('已切换来源，点击查询书籍重新查询。');};
function continueScannedBook(useResult){if(syncBusy||storageBusy||storageBroken){toast('请先完成同步或恢复数据，再添加书籍');return;}const isbn=canonicalISBN($('#scan-isbn').value);if(!isbn){scanStatus('请先输入有效 ISBN');return;}const draft=useResult&&scanResult?{...scanResult}:{isbn};$('#scan-dialog').close();openEditor(draft);$('#editor-title').textContent='确认并添加书籍';}
$('#use-scan').onclick=()=>continueScannedBook(true);$('#manual-scan').onclick=()=>continueScannedBook(false);
document.addEventListener('visibilitychange',()=>{if(document.hidden){scanner.stop();if($('#scan-dialog').open)scanStatus('摄像头已暂停，返回后可点击开启摄像头继续。');}});window.addEventListener('pagehide',()=>scanner.stop());
setSyncStatus('正在读取本地书库…');
void initializeLibrary().then(initializeSync);
