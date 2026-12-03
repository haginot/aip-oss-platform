// Generic lifecycle screen. All authority and controls are enforced by the server;
// this page only renders what the current session may read.
const $=id=>document.getElementById(id);
let session,definitions=[],definition,selected;
const statusLabels={ACTIVE:'進行中',COMPLETED:'完了',CANCELLED:'取消済'};
const effectLabels={READY:'送信待ち',UNKNOWN:'結果不明・照合が必要',ACCEPTED:'受理済'};

async function api(operation,body={},key=crypto.randomUUID()){
 const r=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':session.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation,body,key})});
 const data=await r.json();
 if(!r.ok){
  // A failed read clears protected values; a failed write re-checks read access first.
  if(operation==='lifecycleRead')clearDetail();
  else if([403,404].includes(r.status)&&body.id){try{await read(body.id);}catch{clearDetail();}}
  throw Error(data.error?.code??'UNAVAILABLE');
 }
 return data.result;
}
const read=id=>api('lifecycleRead',{id,purpose:definition.governance.purpose});
// Legal and regulatory values are templates until the company's confirmers confirm them.
const companyPolicyText=p=>!p||p.status==='MISSING'?'会社別設定なし（導入不可）':(p.status==='CONFIRMED'?`確認済み（${p.confirmedBy} ${p.confirmedAt}）`:'未確認のテンプレート（法的保証ではありません）')+' / 確認担当: '+[...new Set(p.rules.map(r=>r.confirmer))].join('、');
async function guard(fn){try{$('message').textContent='';await fn();}catch(error){$('message').textContent='操作を完了できません: '+error.message;}}
function clearDetail(){
 selected=undefined;$('detail').hidden=true;delete $('detail').dataset.id;
 for(const key of ['status','handoff','stages','case-title','case-content','case-attributes','approvals','effects','history'])$(key).replaceChildren();
 for(const key of ['note','evidence-source','evidence-label','edit-content','cancel-reason','target'])$(key).value='';
}
function item(parent,text,tag='li'){const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;}

function renderDefinition(){
 definition=definitions.find(d=>d.id===$('definition').value)??definitions[0];if(!definition)return;
 const g=definition.governance,rows=[['業務',definition.issueId+' '+definition.title],['主管',g.owner],['担当',g.assignee],['承認者',g.approvers.join('、')],['情報分類',g.classification],['利用目的',g.purpose],['保全期限',g.retention],['法域',g.jurisdiction.join('、')],['外部効果',g.externalEffect],['取消条件',g.cancellation],['復旧条件',g.recovery],['工程',definition.stages.map(s=>s.label).join('→')],['版',definition.version],['会社別確認',companyPolicyText(definition.companyPolicy)]];
 $('governance').replaceChildren();for(const [k,v] of rows){item($('governance'),k,'dt');item($('governance'),v,'dd');}
 $('controls').replaceChildren();for(const c of definition.controls)item($('controls'),'統制: '+c.counterexample+' を拒否・検出');
 const fieldset=$('attributes');fieldset.replaceChildren();item(fieldset,'業務属性','legend');
 for(const [name,a] of Object.entries(definition.attributes)){
  const label=document.createElement('label');label.textContent=a.label+(a.required?'（必須）':'')+' ';
  const input=document.createElement('input');input.dataset.attribute=name;input.dataset.type=a.type;input.id='attribute-'+name;
  if(a.type==='boolean')input.type='checkbox';else if(a.type==='date')input.type='text';else input.type='text';
  if(a.type==='strings')input.placeholder='カンマ区切り';label.append(input);fieldset.append(label);
 }
}
function attributeValues(){
 const values={};
 for(const input of $('attributes').querySelectorAll('input')){
  const type=input.dataset.type,raw=input.value.trim();
  if(type==='boolean'){values[input.dataset.attribute]=input.checked;continue;}
  if(!raw)continue;
  // Invalid numbers are sent as typed; the server rejects them and the user corrects the field.
  values[input.dataset.attribute]=type==='integer'?(/^-?\d+$/.test(raw)?Number(raw):raw):type==='strings'?raw.split(/[,、]/).map(x=>x.trim()).filter(Boolean):raw;
 }
 return values;
}
async function loadCases(){
 const {items}=await api('lifecycleList',{definition:definition.id,purpose:definition.governance.purpose});$('cases').replaceChildren();
 for(const x of items){const button=document.createElement('button');button.textContent=(x.embargoed?'（解禁前）':x.title)+' / '+statusLabels[x.status]+' / '+(x.stage??'');button.onclick=()=>guard(()=>show(x.id));$('cases').append(button);}
}
async function show(id){
 const x=await read(id);selected=x;$('detail').hidden=false;$('detail').dataset.id=x.id;$('detail').dataset.status=x.status;
 $('status').textContent=`状態: ${statusLabels[x.status]} / 現在工程: ${x.stage?.label??'なし'} / 版: ${x.revision}`;
 $('handoff').textContent=x.handoff?`部門間引継ぎ: 経路 ${x.handoff.journey} / 工程 ${x.handoff.sequence} / 前工程の案件 ${x.handoff.upstream}`:'';
 $('stages').replaceChildren();for(const s of x.stages){const node=item($('stages'),s.label+(s.completed?'（完了）':''));node.className=s.completed?'done':x.stage?.id===s.id?'current':'';}
 $('case-title').textContent=x.embargoed?'解禁前のため内容は表示されません':x.title;$('case-content').textContent=x.content??'';
 $('case-attributes').replaceChildren();for(const [k,v] of Object.entries(x.attributes)){item($('case-attributes'),definition.attributes[k]?.label??k,'dt');item($('case-attributes'),Array.isArray(v)?v.join('、'):String(v),'dd');}
 $('approvals').replaceChildren();for(const v of x.approvals)item($('approvals'),`${v.stage}: ${v.actor} ${v.decision==='APPROVE'?'承認':'差戻し'}${v.current?'':'（旧版）'}`);
 $('effects').replaceChildren();for(const e of x.effects)item($('effects'),`${e.stage}: ${effectLabels[e.state]} (${e.operationId})`);
 $('history').replaceChildren();for(const h of x.history)item($('history'),`${h.at} ${h.actor} ${h.event}${h.stage?' '+h.stage:''}`);
}
$('definition').onchange=()=>guard(async()=>{renderDefinition();renderManual();clearDetail();history.replaceState(null,'','/lifecycle?definition='+encodeURIComponent(definition.id));await loadCases();});
$('create').onsubmit=event=>{event.preventDefault();guard(async()=>{
 const scope=session.scopes.find(s=>s.classification===definition.governance.classification);if(!scope)throw Error('PERMISSION_DENIED');
 const journey=$('handoff-journey').value.trim(),eventId=$('handoff-event').value.trim();
 const result=await api('lifecycleCreate',{id:$('new-id').value,definition:definition.id,scope,title:$('title').value,content:$('content').value,attributes:attributeValues(),...(journey||eventId?{handoff:{journey,eventId}}:{})});
 $('new-id').value=crypto.randomUUID();await loadCases();await show(result.id);$('message').textContent='起案を保存しました';
});};
$('advance').onsubmit=event=>{event.preventDefault();guard(async()=>{
 const body={id:selected.id,revision:selected.revision,stage:selected.stage.id,note:$('note').value};
 if($('evidence-source').value)body.evidence=[{source:$('evidence-source').value,label:$('evidence-label').value||'根拠'}];
 if($('edit-content').value)body.content=$('edit-content').value;
 await api('lifecycleAdvance',body);for(const key of ['note','evidence-source','evidence-label','edit-content'])$(key).value='';await show(selected.id);$('message').textContent='工程を記録しました';
});};
for(const [button,decision] of [['approve','APPROVE'],['return','RETURN']])$(button).onclick=()=>guard(async()=>{await api('lifecycleApprove',{id:selected.id,revision:selected.revision,stage:selected.stage.id,decision});await show(selected.id);});
for(const mode of ['dispatch','reconcile'])$(mode).onclick=()=>guard(async()=>{const stage=mode==='dispatch'?selected.stage.id:selected.effects.find(e=>e.state==='UNKNOWN')?.stage;const result=await api('lifecycleWork',{id:selected.id,stage,mode});await show(selected.id);$('message').textContent='外部連携: '+result.state;});
$('cancel').onclick=()=>guard(async()=>{await api('lifecycleCancel',{id:selected.id,revision:selected.revision,reason:$('cancel-reason').value});await show(selected.id);});
// Evidence-grounded drafting (ENT-605). The server grounds and holds; the page only shows and confirms.
let draft;
const reasons={EXCERPT_NOT_IN_SOURCE:'抜粋が原文にありません（誤抽出）',UNGROUNDED:'根拠文書が指定されていません',MISSING_EVIDENCE:'根拠が見つかりません',VALUE_NOT_IN_EXCERPT:'値が抜粋に含まれていません',UNKNOWN_FIELD:'定義にない項目です',INVALID_VALUE:'値の形式が不正です',MALFORMED_OUTPUT:'抽出結果が不正です'};
function renderManual(){
 const box=$('draft-manual');box.hidden=$('draft-mode').value!=='manual';box.replaceChildren();item(box,'手入力の値と原文の抜粋','legend');
 for(const [name,a] of Object.entries(definition.attributes)){for(const [suffix,label] of [['value',a.label+' の値'],['excerpt',a.label+' の原文抜粋']]){const l=document.createElement('label');l.textContent=label+' ';const input=document.createElement('input');input.id=`draft-${suffix}-${name}`;l.append(input);box.append(l);}}
}
function renderDraft(){
 $('draft-result').hidden=false;$('draft-state').textContent=draft.state==='PROPOSED'?'提案（全項目の確認が必要）':draft.state==='HELD'?'保留：根拠不足または誤抽出':'確定済み';
 $('draft-issues').replaceChildren();for(const i of draft.issues)item($('draft-issues'),`${definition.attributes[i.field]?.label??i.field??'出力'}: ${reasons[i.reason]??i.reason}`);
 $('draft-fields').replaceChildren();
 for(const [name,value] of Object.entries(draft.attributes)){
  const tr=document.createElement('tr'),check=document.createElement('input');check.type='checkbox';check.id='draft-confirm-'+name;check.dataset.field=name;
  const cell=document.createElement('td');cell.append(check);tr.append(cell);
  for(const text of [definition.attributes[name]?.label??name,Array.isArray(value)?value.join('、'):String(value),`${draft.citations[name].documentId}@${draft.citations[name].version}: ${draft.citations[name].excerpt}`]){const td=document.createElement('td');td.textContent=text;tr.append(td);}
  $('draft-fields').append(tr);
 }
 $('draft-confirm').disabled=draft.state!=='PROPOSED';
}
$('draft-mode').onchange=renderManual;
$('draft').onsubmit=event=>{event.preventDefault();guard(async()=>{
 const scope=session.scopes.find(s=>s.classification===definition.governance.classification);if(!scope)throw Error('PERMISSION_DENIED');
 const evidence=[{objectId:$('draft-object').value.trim(),documentId:$('draft-document').value.trim(),version:Number($('draft-version').value)}];
 const body={id:crypto.randomUUID(),definition:definition.id,scope,title:$('draft-title').value,evidence,mode:$('draft-mode').value};
 if(body.mode==='manual'){body.fields={};for(const name of Object.keys(definition.attributes)){const value=$('draft-value-'+name).value.trim(),excerpt=$('draft-excerpt-'+name).value;if(value)body.fields[name]={value,documentId:evidence[0].documentId,excerpt};}}
 draft=await api('lifecycleDraft',body);renderDraft();
});};
$('draft-confirm').onclick=()=>guard(async()=>{
 const confirmed=[...document.querySelectorAll('#draft-fields input:checked')].map(x=>x.dataset.field);
 const result=await api('lifecycleDraftConfirm',{id:draft.id,revision:draft.revision,caseId:crypto.randomUUID(),content:$('draft-content').value||'根拠文書から作成し、全項目を確認した',confirmed});
 draft={...draft,state:'CONFIRMED'};renderDraft();await loadCases();await show(result.case.id);$('message').textContent='確認済みの下書きから案件を作成しました';
});
$('reload').onclick=()=>guard(loadCases);$('open').onclick=()=>guard(()=>show($('target').value));
await guard(async()=>{
 const response=await fetch('/session');if(!response.ok)return;session=await response.json();$('identity').textContent='ログイン中: '+session.actor;$('workspace').hidden=false;$('new-id').value=crypto.randomUUID();
 ({definitions}=await api('lifecycleDefinitions'));
 for(const d of definitions){const option=document.createElement('option');option.value=d.id;option.textContent=d.issueId+' '+d.title;$('definition').append(option);}
 const wanted=new URLSearchParams(location.search).get('definition');if(wanted&&definitions.some(d=>d.id===wanted))$('definition').value=wanted;
 renderDefinition();renderManual();await loadCases();
 const wantedCase=new URLSearchParams(location.search).get('case');if(wantedCase){$('target').value=wantedCase;await show(wantedCase);}
});
