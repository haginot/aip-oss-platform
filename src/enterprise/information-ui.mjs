// Information state screen (ENT-2501..2503). Renders only what the server returns.
const $=id=>document.getElementById(id);let session,selected;
const stateLabels={CONSIDERING:'検討中',ANNOUNCEMENT_PLANNED:'公表予定',ANNOUNCED:'正式公表',SIGNED:'契約締結',COMPLETED:'取引完了',TERMINATED:'破談・検討終了',CORRECTED:'訂正',WITHDRAWN:'撤回',UNKNOWN:'不明'};
const reasonLabels={NOT_A_PARTICIPANT:'案件参加者ではありません',ITEM_NOT_PUBLISHED:'未公表の項目です',NOT_OFFICIALLY_PUBLISHED:'正式公表が確認されていません',PURPOSE:'利用目的が対象外です',STATE_UNCERTAIN:'状態が不明または矛盾しています',EXPIRED:'有効期間外です',RECONCILE_REQUIRED:'鮮度切れ・照合が必要です',TERMINATED_NOT_PLANNABLE:'破談案件は計画に使えません',ITEM_CLASSIFICATION:'項目の機密性により利用できません',PENDING_STATE_CHANGE:'状態変更の承認待ちです',WITHDRAWN:'撤回済みです'};
async function api(operation,body={}){
 const r=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':session.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation,body,key:crypto.randomUUID()})});
 const data=await r.json();if(!r.ok){if(operation==='infoRead')clearDetail();throw Error(data.error?.code??'UNAVAILABLE');}return data.result;
}
async function guard(fn){try{$('message').textContent='';await fn();}catch(error){$('message').textContent='操作を完了できません: '+error.message;}}
function cell(tr,text,className){const td=document.createElement('td');td.textContent=text;if(className)td.className=className;tr.append(td);}
function clearDetail(){selected=undefined;$('detail').hidden=true;for(const id of ['summary','items','history','decision'])$(id).replaceChildren();}
async function loadFreshness(){
 const {items}=await api('infoFreshness');$('freshness').replaceChildren();
 for(const x of items){const tr=document.createElement('tr');tr.dataset.id=x.id;
  cell(tr,x.id);cell(tr,x.title);cell(tr,stateLabels[x.state]??x.state);cell(tr,`${x.version} / ${x.sourceVersion}${x.gap?'（欠落あり）':''}`,x.gap?'warn':'');
  cell(tr,`${new Date(x.checkedAt).toLocaleString('ja-JP')}（${x.ageMinutes}分前）${x.stale?' 鮮度切れ':''}`,x.stale?'warn':'');cell(tr,String(x.failures));cell(tr,x.owner);
  cell(tr,`${new Date(x.recheckDue).toLocaleString('ja-JP')}${x.overdue?' 期限超過':''}`,x.overdue?'warn':'');cell(tr,Object.entries(x.dependents).map(([k,v])=>`${k}:${v}`).join(' ')||'—');
  tr.onclick=()=>guard(()=>show(x.id));$('freshness').append(tr);}
}
async function show(id){
 selected=await api('infoRead',{id});$('detail').hidden=false;$('detail').dataset.id=id;
 $('summary').textContent=`${selected.title??'（参加者以外には件名非表示）'} / 状態: ${stateLabels[selected.state]} / 版 ${selected.version}${selected.pending?` / 承認待ち: ${stateLabels[selected.pending.to]}`:''}`;
 $('items').replaceChildren();for(const [key,v] of Object.entries(selected.items)){const tr=document.createElement('tr');cell(tr,v.label+` (${key})`);cell(tr,v.value);cell(tr,v.classification);cell(tr,v.published?'公表済':'未公表');$('items').append(tr);}
 $('history').replaceChildren();for(const h of selected.history){const li=document.createElement('li');li.textContent=`${h.at} ${h.actor} ${h.event}${h.to?' '+h.to:''} (版${h.version})`;$('history').append(li);}
}
$('create').onsubmit=event=>{event.preventDefault();guard(async()=>{
 const items={};for(const row of document.querySelectorAll('.item')){const part=name=>row.querySelector(`[data-part=${name}]`).value.trim();if(part('value'))items[part('key')]={label:part('label'),value:part('value'),classification:part('classification')};}
 const scope=session.scopes.find(s=>s.classification==='CONFIDENTIAL');if(!scope)throw Error('PERMISSION_DENIED');
 const x=await api('infoCreate',{id:$('new-id').value.trim(),scope,title:$('title').value,caseId:$('case-id').value.trim(),legalEntityId:$('entity').value.trim(),state:$('state').value,items,purposes:$('purposes').value.split(',').map(x=>x.trim()).filter(Boolean),validFrom:$('valid-from').value,basis:[{source:$('basis-source').value,label:$('basis-label').value}],recheckDue:$('recheck').value});
 await loadFreshness();await show(x.id);$('message').textContent='登録しました';
});};
$('transition').onclick=()=>guard(async()=>{
 const to=$('to').value,body={id:selected.id,revision:selected.revision,to,basis:[{source:$('t-source').value,label:$('t-label').value}],validFrom:new Date().toISOString()};
 if(to==='ANNOUNCED')body.publication={medium:'synthetic-official-site',versionDigest:'0'.repeat(64),items:$('publish-items').value.split(',').map(x=>x.trim()).filter(Boolean),confirmedAt:new Date().toISOString()};
 await api('infoTransition',body);await show(selected.id);await loadFreshness();
});
for(const [button,decision] of [['approve','APPROVE'],['reject','REJECT']])$(button).onclick=()=>guard(async()=>{await api('infoApprove',{id:selected.id,revision:selected.revision,decision});await show(selected.id);await loadFreshness();});
$('decide').onclick=()=>guard(async()=>{const r=await api('infoDecide',{id:selected.id,action:$('d-action').value,purpose:$('d-purpose').value.trim(),destination:$('d-destination').value});$('decision').textContent=r.allowed?'利用できます':'利用できません: '+r.reasons.map(x=>reasonLabels[x]??x).join('、');});
$('reload').onclick=()=>guard(loadFreshness);$('open').onclick=()=>guard(()=>show($('target').value.trim()));
await guard(async()=>{const response=await fetch('/session');if(!response.ok)return;session=await response.json();$('identity').textContent='ログイン中: '+session.actor;$('workspace').hidden=false;
 $('new-id').value='unit-'+crypto.randomUUID().slice(0,8);$('valid-from').value=new Date().toISOString();$('recheck').value=new Date(Date.now()+30*86400000).toISOString();await loadFreshness();});
