// Cross-department inbox (ENT-601). The server decides which rows exist; this page
// renders only what lifecycleInbox returned and never computes counts itself.
const $=id=>document.getElementById(id);
let session,inbox={actionable:[],mine:[],returned:[],counts:{actionable:0,mine:0,returned:0}},definitions=[],list='actionable';
const statusLabels={ACTIVE:'進行中',COMPLETED:'完了',CANCELLED:'取消済'};
async function api(operation,body={}){
 const r=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':session.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation,body,key:crypto.randomUUID()})});
 const data=await r.json();if(!r.ok)throw Error(data.error?.code??'UNAVAILABLE');return data.result;
}
async function guard(fn){try{$('message').textContent='';await fn();}catch(error){$('message').textContent='操作を完了できません: '+error.message;}}
function render(){
 for(const key of ['actionable','mine','returned']){$('count-'+key).textContent=String(inbox.counts[key]);$('tab-'+key).setAttribute('aria-selected',String(key===list));}
 $('inbox-count').textContent=String(inbox.counts.actionable);
 $('items').replaceChildren();
 for(const item of inbox[list]){
  const tr=document.createElement('tr');
  for(const value of [item.issueId+' '+(definitions.find(d=>d.id===item.definition)?.title??''),item.title??'（解禁前・目的確認が必要なため件名非表示）',item.stage??'—',statusLabels[item.status]??item.status]){const td=document.createElement('td');td.textContent=value;tr.append(td);}
  const td=document.createElement('td'),a=document.createElement('a');a.textContent='開く';a.href=`/lifecycle?definition=${encodeURIComponent(item.definition)}&case=${encodeURIComponent(item.id)}`;td.append(a);tr.append(td);$('items').append(tr);
 }
}
async function load(){inbox=await api('lifecycleInbox',$('department').value?{department:$('department').value}:{});render();}
for(const key of ['actionable','mine','returned'])$('tab-'+key).onclick=()=>{list=key;render();};
$('department').onchange=()=>guard(load);
$('open').onclick=()=>guard(async()=>{
 const id=$('target').value.trim();if(!/^[-a-zA-Z0-9_.:]{1,128}$/.test(id))throw Error('INVALID_ARGUMENT');
 const item=['actionable','mine','returned'].flatMap(k=>inbox[k]).find(x=>x.id===id);if(!item)throw Error('NOT_FOUND');
 location.href=`/lifecycle?definition=${encodeURIComponent(item.definition)}&case=${encodeURIComponent(item.id)}`;
});
$('target').onkeydown=event=>{if(event.key==='Enter')$('open').click();};
await guard(async()=>{
 const response=await fetch('/session');if(!response.ok)return;session=await response.json();$('identity').textContent='ログイン中: '+session.actor;$('workspace').hidden=false;
 ({definitions}=await api('lifecycleDefinitions'));
 for(const department of [...new Set(definitions.map(d=>d.department))].sort()){const option=document.createElement('option');option.value=department;option.textContent=department;$('department').append(option);}
 await load();
});
