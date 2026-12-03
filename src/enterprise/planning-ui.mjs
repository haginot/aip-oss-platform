// Business planning screen (ENT-2401..2415). Renders only what the server returns;
// every decision (visibility, suppression, staleness, approval) is made server-side.
const $=id=>document.getElementById(id);let session;
const labels={CONFIDENTIAL:'機密',RESTRICTED:'極秘（個人情報等）',STRICT:'厳秘',INTERNAL:'社内',PUBLIC:'公開'};
const states={CURRENT:'最新',QUEUED:'実行待ち',RUNNING:'実行中',SUCCEEDED:'成功',FAILED:'失敗',CANCELLED:'取消済み',TRUNCATED:'打切り（未完了）',REVOKED:'権限失効で停止',APPROVED:'承認済み',
 ENVIRONMENT_CHANGED:'実行環境の変更で停止',DECLARED:'目標宣言済み',PASSED:'合格',FAILED_QUALITY:'不合格（隔離）',REJECTED_LEAKAGE:'漏洩検出で却下',DRAFT:'案',CONFIRMED:'確定',PROPOSED:'起案',
 REFLECTED:'反映済み',PARTIALLY_REFLECTED:'一部反映',VALID:'有効',DEGRADED:'有効性低下',INVALID:'無効',OPEN:'見直し中',RESOLVED:'見直し完了',CLOSED:'締め済み',ACTIVE:'有効'};
async function api(operation,body={}){
 const r=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':session.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation,body,key:crypto.randomUUID()})});
 const data=await r.json();if(!r.ok)throw Error(data.error?.code??'UNAVAILABLE');return data.result;
}
async function guard(fn,done){try{$('message').textContent='';await fn();if(done)$('message').textContent=done;}catch(error){$('message').textContent='操作を完了できません: '+error.message;}}
function cell(tr,text,className){const td=document.createElement('td');td.textContent=text??'—';if(className)td.className=className;tr.append(td);return td;}
function row(tbody,values,attrs={}){const tr=document.createElement('tr');for(const [k,v] of Object.entries(attrs))tr.dataset[k]=v;for(const v of values)cell(tr,...[v].flat());tbody.append(tr);return tr;}
const fmt=x=>typeof x==='number'?(Math.abs(x)>=1000?Math.round(x).toLocaleString('ja-JP'):Number(x.toPrecision(4)).toString()):x===null||x===undefined?'—':String(x);
const pct=x=>x===null||x===undefined?'—':(x*100).toFixed(1)+'%';
const csv=x=>x.split(',').map(v=>v.trim()).filter(Boolean);
function constraintsText(c){if(!c)return '—';return `機密区分: ${labels[c.classification]??c.classification} / 対象部門: ${c.scopes.map(s=>s.departmentId).join('・')||'—'} / 利用目的: ${c.purposes.join('・')||'—'} / 使用項目: ${c.columns.length}件 / 未公表情報: ${c.units.length?'含む':'なし'} / 個人データ: ${c.personal?'含む':'なし'}`;}

// --- object view -------------------------------------------------------------
const kinds={artifact:'派生データ',model:'確率モデル',job:'試算ジョブ',declaration:'予測目標の宣言',forecast:'予測モデル',budget:'予算',variance:'差異分析',period:'会計期間',resource:'資源計画',comparison:'施策比較',decision:'決定',proposal:'変更案',rolling:'ローリング予測'};
async function show(id){
 const x=await api('planRead',{id}),h=await api('planHistory',{id});
 $('object').dataset.id=id;$('summary').textContent=`${x.id} / ${kinds[x.kind]??x.kind} / 状態: ${states[x.state]??x.state} / 改訂 ${x.revision}${x.stale?' / 入力が更新されたため古い結果です':''}`;
 $('facts').replaceChildren();for(const [k,v] of Object.entries(facts(x)))row($('facts'),[k,v]);
 $('constraints').textContent=constraintsText(x.constraints);
 $('history').replaceChildren();for(const e of h.events){const li=document.createElement('li');li.textContent=`${e.at} ${e.actor} ${e.event} → ${states[e.state]??e.state}`;$('history').append(li);}
 if(x.kind==='resource')renderResources(x);
 return x;
}
function facts(x){
 const out={};
 if(x.kind==='artifact')Object.assign(out,{'種類':x.artifactKind,'時点':x.asOf,'目的':x.purpose,'定義版':Object.entries(x.definitions).map(([k,v])=>`${k} v${v}`).join(', '),'系譜（参照レコード数）':String(x.lineage.length),'内容ダイジェスト':x.contentDigest.slice(0,16),'最新性':x.stale?`古い（更新: ${x.changedRecords.join(', ')}）`:'最新'});
 for(const [k,v] of Object.entries(x.facts??{}))out[k]=typeof v==='string'?v:JSON.stringify(v);
 return out;
}
$('open').onclick=()=>guard(()=>show($('target').value.trim()));

// --- ENT-2411 point-in-time query ----------------------------------------------
function queryBody(){
 const where=Object.fromEntries(csv($('q-where').value).map(x=>{const [k,...v]=x.split('=');const s=v.join('=').trim();return [k.trim(),s!==''&&!Number.isNaN(Number(s))&&!/^\d{4}-\d{2}$/.test(s)?Number(s):s];}));
 const body={type:$('q-type').value,asOf:$('q-asof').value.trim(),purpose:$('q-purpose').value.trim()};
 if(Object.keys(where).length)body.where=where;if($('q-from').value.trim())body.periodFrom=$('q-from').value.trim();if($('q-to').value.trim())body.periodTo=$('q-to').value.trim();
 if($('q-measure').value.trim())body.aggregate={measure:$('q-measure').value.trim(),by:csv($('q-by').value)};
 return body;
}
function renderQuery(r){
 $('q-head').replaceChildren();$('q-rows').replaceChildren();const head=document.createElement('tr');$('q-head').append(head);
 if(r.aggregate){
  for(const h of [...r.aggregate.by,`${r.aggregate.measure}（${r.aggregate.rule}${r.aggregate.currency?' '+r.aggregate.currency:''}）`,'件数','人数'])cell(head,h);
  for(const g of r.groups)row($('q-rows'),[...r.aggregate.by.map(n=>g[n]),[g.suppressed?'秘匿（少人数）':fmt(g.value),g.suppressed?'warn':'num'],fmt(g.n),fmt(g.people)]);
  $('q-summary').textContent=`集計 ${r.groups.length}グループ / 定義版 v${r.definitionVersion} / 時点 ${r.asOf}${r.aggregate.minGroupSize?` / 最小集計人数 ${r.aggregate.minGroupSize}`:''} / ${constraintsText(r.constraints)}`;return;
 }
 const columns=[...new Set(r.rows.flatMap(x=>Object.keys(x.values)))];for(const h of ['ID','版','記録時点','会計期間',...columns,'出典'])cell(head,h);
 for(const x of r.rows)row($('q-rows'),[x.id,String(x.version),x.recordedAt,x.fiscal?`FY${x.fiscal.year}-${x.fiscal.period}`:'—',...columns.map(n=>fmt(x.values[n])),`${x.lineage.source} ${x.lineage.sourceVersion}`],{id:x.id});
 $('q-summary').textContent=`${r.count}件 / 定義版 v${r.definitionVersion} / 時点 ${r.asOf} / ${constraintsText(r.constraints)}`;
}
$('q-run').onclick=()=>guard(async()=>renderQuery(await api('planQuery',queryBody())));
$('q-derive').onclick=()=>guard(async()=>{
 const body=queryBody(),scope=session.scopes.find(s=>s.departmentId==='synthetic-corporate')??session.scopes[0];
 const x=await api('planDerive',{id:$('q-artifact').value.trim(),kind:body.aggregate?'aggregate':'dataset',scope,query:body});$('target').value=x.id;await show(x.id);
},'派生データを保存しました');

// --- ENT-2412 models -------------------------------------------------------------
const corporate=()=>session.scopes.find(s=>s.departmentId==='synthetic-corporate')??session.scopes[0];
const MODEL_TEMPLATE={variables:{demand:{dist:'normal',mean:400,sd:40},price:{dist:'triangular',min:27000,mode:29800,max:31000},unitCost:{dist:'uniform',min:15000,max:17000}},
 correlation:{variables:['demand','price'],matrix:[[1,-0.4],[-0.4,1]]},shocks:[{id:'outage',probability:0.05,effects:[{variable:'demand',multiply:0.6}]}],
 outputs:{revenue:'demand*price',profit:'demand*(price-unitCost)-1500000'},targets:{profit:3500000}};
$('m-create').onclick=()=>guard(async()=>{
 let spec;try{spec=JSON.parse($('m-spec').value);}catch{throw Error('INVALID_ARGUMENT');}
 const x=await api('simModelCreate',{id:$('m-id').value.trim(),version:Number($('m-version').value),scope:corporate(),purpose:$('m-purpose').value.trim(),description:'画面から登録したモデル',inputs:csv($('m-inputs').value),spec});
 $('j-model').value=x.model;$('j-version').value=String(x.version);$('target').value=x.id;await show(x.id);
},'モデルを登録しました');

// --- ENT-2414 jobs ---------------------------------------------------------------
const TERMINAL=['SUCCEEDED','FAILED','CANCELLED','TRUNCATED','REVOKED','ENVIRONMENT_CHANGED','STALE','APPROVED'];
const sources={observation:'観測ノイズ',parameter:'パラメータ推定',model:'モデル仮定'};
let job;
function renderJob(j){
 job=j;const v=j.verifications.at(-1);
 $('j-status').textContent=`${j.id} / 状態: ${states[j.state]??j.state} / 試行 ${j.progress.trialsDone}/${j.progress.trials} / seed ${j.snapshot.seed} / 第${j.attempt}回`+
  (j.truncation?` / 打切り: ${j.truncation.reason}（${j.truncation.trialsCompleted}試行で停止・結果なし）`:'')+(j.failure?` / 失敗: ${j.failure.reason}`:'')+(v?` / 再現確認: ${v.outcome}`:'')+(j.approval?` / 承認: ${j.approval.by.actor}`:'')+(j.stale?' / 入力が更新されたため使用できません':'');
 for(const id of ['j-outputs','j-uncertainty','j-sensitivity'])$(id).replaceChildren();
 if(!j.result)return;
 for(const [o,x] of Object.entries(j.result.outputs)){
  row($('j-outputs'),[o,[fmt(x.mean),'num'],[fmt(x.standardError),'num'],[fmt(x.quantiles.p05),'num'],[fmt(x.quantiles.p50),'num'],[fmt(x.quantiles.p95),'num'],x.target?`${pct(x.target.probability)}（目標 ${fmt(x.target.value)}以上）`:'—',[fmt(x.tailLoss5),'num']],{output:o});
  row($('j-uncertainty'),[o,...['observation','parameter','model'].map(k=>[`${fmt(x.uncertainty[k])}（${pct(x.uncertainty[k]/x.uncertainty.total)}）`,'num'])]);
  for(const [v,rho] of Object.entries(x.sensitivity))row($('j-sensitivity'),[o,v,[fmt(rho),'num']]);
 }
}
const jobView=async id=>{const j=await api('planRead',{id});renderJob(j);return j;};
$('j-create').onclick=()=>guard(async()=>{
 const trials=Number($('j-trials').value),seed=Number($('j-seed').value.trim());
 const j=await api('simJobCreate',{id:$('j-id').value.trim(),scope:corporate(),model:$('j-model').value.trim(),version:Number($('j-version').value),purpose:'simulation',seed:Number.isSafeInteger(seed)&&$('j-seed').value.trim()!==''?seed:null,trials,
  limits:{maxTrials:trials,maxCostUnits:Number($('j-cost').value),maxMillis:Number($('j-millis').value)}});
 renderJob(j);$('target').value=j.id;
},'ジョブを作成しました');
$('j-run').onclick=()=>guard(async()=>{let j=job;for(let i=0;i<500&&!TERMINAL.includes(j.state);i++)j=await api('simJobStep',{id:j.id});renderJob(j);await show(j.id);},'実行が終了しました');
$('j-cancel').onclick=()=>guard(async()=>{renderJob(await api('simJobCancel',{id:job?.id??$('j-id').value.trim(),reason:'画面から取消'}));},'取り消しました');
$('j-retry').onclick=()=>guard(async()=>{renderJob(await api('simJobRetry',{id:job.id}));},'再試行を登録しました');
$('j-verify').onclick=()=>guard(async()=>{const j=await api('simJobVerify',{id:job?.id??$('j-id').value.trim()});renderJob(j);await show(j.id);},'再現性を確認しました');
$('j-approve').onclick=()=>guard(async()=>{const id=$('j-id').value.trim(),current=await jobView(id);renderJob(await api('simJobApprove',{id,revision:current.revision}));await show(id);},'承認しました');

// --- ENT-2413 forecast models ------------------------------------------------------
let forecast;
function renderForecast(x){
 forecast=x;const e=x.evaluation;$('f-evaluation').replaceChildren();for(const [k,v] of Object.entries(x.facts))row($('f-evaluation'),[k,v]);
 $('f-status').textContent=`${x.id} / 状態: ${states[x.state]??x.state}`+(e?` / ${e.metric}=${fmt(e.value)}（目標 ${e.comparator} ${e.threshold}: ${e.met?'達成':'未達'}） / 基準予測に対するスキル ${fmt(e.metrics.skill)}`:` / 漏洩: ${x.leakage.map(f=>f.check).join(', ')}`)+(e?.warnings.length?` / 要確認: ${e.warnings.join(', ')}`:'');
}
$('f-declare').onclick=()=>guard(async()=>{
 const target=$('f-target').value,metric=$('f-metric').value,threshold=Number($('f-threshold').value.trim()),nominal=Number($('f-coverage').value);
 const accuracy={metric,[metric==='brierSkill'?'min':'max']:$('f-threshold').value.trim()===''||!Number.isFinite(threshold)?null:threshold};
 const body={id:$('f-decl').value.trim(),scope:corporate(),target,use:$('f-use').value.trim(),purpose:'forecast',accuracy};
 if(target!=='churn')body.coverage={nominal,min:Number(Math.max(0.01,nominal-0.15).toFixed(2)),max:Number(Math.min(0.99,nominal+0.15).toFixed(2))};
 const d=await api('fcDeclare',body);$('target').value=d.id;await show(d.id);
},'評価前の目標を宣言しました');
$('f-train').onclick=()=>guard(async()=>{
 const split={trainTo:$('f-train-to').value.trim(),validationTo:$('f-valid-to').value.trim(),...($('f-target').value==='churn'?{entityHoldout:0.3}:{})};
 const x=await api('fcTrain',{id:$('f-id').value.trim(),scope:corporate(),declaration:$('f-decl').value.trim(),dataset:$('f-dataset').value.trim(),split,endpoint:$('f-endpoint').value});
 renderForecast(x);$('target').value=x.id;await show(x.id);
},'学習と評価が終了しました');
$('f-approve').onclick=()=>guard(async()=>{
 const id=$('f-id').value.trim(),x=await api('planRead',{id});
 renderForecast(await api('fcApprove',{id,revision:x.revision,expiresAt:new Date(Date.now()+30*86400000).toISOString(),acknowledge:$('f-ack').checked?x.evaluation?.warnings??[]:[]}));await show(id);
},'承認しました');

// --- ENT-2401 budgets ------------------------------------------------------------------
const RULES={currency:'JPY',fiscalYearStartMonth:4,allocation:{pool:'shared-it',basis:'headcount'}};
const department=id=>session.scopes.find(s=>s.departmentId===id)??fail_('PERMISSION_DENIED');
function fail_(code){throw Error(code);}
const yen=x=>x===null||x===undefined?'—':Math.round(x).toLocaleString('ja-JP');
function renderBudget(x){
 $('b-status').textContent=`${x.id} / 状態: ${states[x.state]??x.state} / 版 ${x.current.version} / 責任者 ${x.owner}`;$('b-lines').replaceChildren();
 row($('b-lines'),['事業・製品・区分','売上（年）','原価（年）','人件費（年）','貢献利益（年）']);
 for(const l of x.current.lines)row($('b-lines'),[l.key,[yen(l.annual.revenue),'num'],[yen(l.annual.cogs),'num'],[yen(l.annual.personnel),'num'],[yen(l.contribution),'num']],{line:l.key});
 row($('b-lines'),['合計',[yen(x.current.totals.revenue),'num'],[yen(x.current.totals.cogs),'num'],[yen(x.current.totals.personnel),'num'],[yen(x.current.totals.contribution),'num']]);
}
$('b-create').onclick=()=>guard(async()=>{
 const drivers=$('b-drivers').value.split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [business,product,segment,...n]=l.split(',').map(v=>v.trim());const num=n.map(v=>v===''||Number.isNaN(Number(v))?null:Number(v));
  return {business,product,segment,units:num[0],price:num[1],retention:num[2],unitCost:num[3],headcount:num[4],costPerHead:num[5]};});
 const x=await api('budgetCreate',{id:$('b-id').value.trim(),scope:department($('b-dept').value),fiscalYear:Number($('b-year').value),owner:$('b-owner').value.trim(),rules:RULES,assumptions:$('b-assumption').value.trim()?[{id:'a1',text:$('b-assumption').value.trim()}]:[],drivers});
 renderBudget(x);$('target').value=x.id;await show(x.id);
},'予算案を作成しました');
$('b-confirm').onclick=()=>guard(async()=>{const id=$('b-id').value.trim(),x=await api('planRead',{id});renderBudget(await api('budgetConfirm',{id,revision:x.revision}));await show(id);},'予算を確定しました');
$('b-consolidate').onclick=()=>guard(async()=>{
 const c=await api('budgetConsolidate',{budgets:csv($('b-consolidate-ids').value)});$('b-lines').replaceChildren();
 row($('b-lines'),['部門（予算）','売上','費用','共通費配賦','貢献利益']);
 for(const d of c.departments)row($('b-lines'),[`${d.department}（${d.budget} 版${d.version}）`,[yen(d.revenue),'num'],[yen(d.cost),'num'],[yen(d.allocated),'num'],[yen(d.contribution),'num']],{department:d.department});
 for(const e of c.eliminations)row($('b-lines'),[`内部取引消去 ${e.ref}`,[yen(-e.amount),'num'],[yen(-e.amount),'num'],'—','—']);
 row($('b-lines'),['全社',[yen(c.company.revenue),'num'],[yen(c.company.cost),'num'],'—',[yen(c.company.profit),'num']],{company:'1'});
 $('b-status').textContent=`全社集約 FY${c.fiscalYear} / ${c.rules.currency} / 期首${c.rules.fiscalYearStartMonth}月 / 配賦 ${c.rules.allocation.pool}（${c.rules.allocation.basis}） / ${c.confirmed?'全部門確定済み':'未確定の予算を含む'}`;
},'全社に集約しました');

// --- ENT-2402 variance -------------------------------------------------------------------
const effectLabels={timing:'時期差（前年実績の月次構成で再配分）',price:'価格差',volume:'数量差',mix:'構成差',total:'差異合計',residual:'残差（検算）'};
function renderVariance(x){
 const v=x.latest;$('v-rows').replaceChildren();
 $('v-status').textContent=`${x.id} / 版 ${x.reports.length} / ${v.basis==='close'?'締め時点':'最新'}（${v.asOf}） / 予算 ${v.budget.id} 版${v.budget.version} / 売上定義 v${v.definitions.revenue}${v.closedPeriodRecalculation?' / 締め済み期間の再計算':''}`;
 for(const r of v.rows)row($('v-rows'),[`予算 ${r.product}`,[yen(r.budget.revenue),'num'],r.actual?`実績 ${yen(r.actual.revenue)}（${r.actual.records.map(q=>q.id+' 版'+q.version).join(', ')}）`:'実績なし（欠損・ゼロ扱いしない）'],{product:r.product});
 for(const [k,label] of Object.entries(effectLabels))row($('v-rows'),[label,[k==='residual'?String(v.effects[k]):yen(v.effects[k]),'num'],k==='timing'?`前年同期 ${v.sources.phasing.length}件`:k==='total'?`実績 ${v.sources.actual.length}件`:''],{effect:k});
 if(v.allocation)row($('v-rows'),['共通費の配賦差',[v.allocation.available?yen(v.allocation.allocation):'算定不可','num'],v.allocation.available?`支出差 ${yen(v.allocation.spend)} / 実績負担割合 ${v.allocation.actualShare}`:v.allocation.reason],{effect:'allocation'});
 row($('v-rows'),['着地見込（実績＋残月）',[yen(v.landing.landing),'num'],`予算 ${yen(v.landing.budget)} / 実績累計 ${yen(v.landing.actualToDate)} / 方式: ${v.landing.method}`],{effect:'landing'});
 for(const [k,label] of [['late','遅延実績'],['adjustments','修正仕訳'],['orgChanges','組織変更'],['missing','欠損']])if(v.quality[k].length)row($('v-rows'),[label,String(v.quality[k].length),v.quality[k].map(q=>q.id??q.product).join(', ')],{quality:k});
}
$('v-run').onclick=()=>guard(async()=>{
 const body={id:$('v-id').value.trim(),scope:department($('b-dept').value),budget:$('v-budget').value.trim(),period:$('v-period').value.trim(),basis:$('v-basis').value};
 if($('v-reason').value.trim())body.reason=$('v-reason').value.trim();if($('v-share').value.trim())body.allocation={budgetShare:Number($('v-share').value),budgetPool:Number($('v-pool').value)};
 const x=await api('varianceAnalyze',body);renderVariance(x);$('target').value=x.id;await show(x.id);
},'差異を分析しました');
$('v-close').onclick=()=>guard(async()=>{await api('periodClose',{scope:department($('b-dept').value),period:$('v-period').value.trim()});},'月次を締めました');

// --- ENT-2403 resources --------------------------------------------------------------------
const findingLabels={SHORTAGE:'不足',HIRING_TOO_LATE:'採用が間に合わない',CAPACITY_EXCEEDED:'設備容量超過',SPEND_LIMIT_EXCEEDED:'支出枠超過',UNAVAILABLE_SKILL:'利用できないスキル',DOUBLE_ALLOCATION:'兼務の二重割当',PERIOD_OVERLAP:'期間重複'};
function renderResources(x){
 $('r-findings').replaceChildren();$('r-utilization').replaceChildren();
 for(const f of x.findings)row($('r-findings'),[findingLabels[f.kind]??f.kind,[f.initiative,f.equipment,f.skill].filter(Boolean).join(' / ')||'計画全体',f.kind==='SHORTAGE'?`${f.month} 需要${f.demand}h 供給${f.supply}h 不足${f.shortage}h`:f.kind==='SPEND_LIMIT_EXCEEDED'?`支出 ${yen(f.spend)} / 枠 ${yen(f.limit)}`:f.kind==='CAPACITY_EXCEEDED'?`${f.month} ${f.demand}h / 容量 ${f.capacity}h`:f.kind==='HIRING_TOO_LATE'?`着任 ${f.available} / 必要 ${f.neededFrom}`:f.month??''],{kind:f.kind});
 for(const f of x.personalFindings)row($('r-findings'),[findingLabels[f.kind]??f.kind,f.person??f.business,f.suppressed?'秘匿（少人数）':f.person?(f.month??f.initiative):`${f.count}件`],{kind:f.kind});
 for(const u of x.utilization)row($('r-utilization'),[`${u.business} ${u.month}`,u.suppressed?'秘匿（少人数）':pct(u.utilization),u.suppressed?'—':String(u.people)]);
 $('r-status').textContent=`${x.id} / 期間 ${x.months[0]}〜${x.months.at(-1)} / 検出 ${x.findings.length+x.personalFindings.length}件${x.people?'':' / 個人別の内訳は表示権限がありません'}`;
}
$('r-create').onclick=()=>guard(async()=>{
 let plan;try{plan=JSON.parse($('r-plan').value);}catch{throw Error('INVALID_ARGUMENT');}
 const x=await api('resourcePlan',{id:$('r-id').value.trim(),scope:corporate(),asOf:new Date().toISOString(),...plan});renderResources(x);$('target').value=x.id;await show(x.id);
},'資源計画を検証しました');

// --- ENT-2404 comparison -----------------------------------------------------------------
function renderComparison(x){
 $('c-rows').replaceChildren();const target=x.target.output;
 for(const r of x.results){
  for(const o of x.outputs){const d=r.probabilistic[o];row($('c-rows'),[r.initiative,'確率的（分布）',o,[yen(d.p05),'num'],[yen(d.p50),'num'],[yen(d.p95),'num'],o===target?pct(d.targetProbability):'—',[yen(d.tailLoss5),'num']],{initiative:r.initiative,output:o});}
  for(const [k,label] of [['pessimistic','悲観シナリオ'],['base','基準シナリオ'],['optimistic','楽観シナリオ']])row($('c-rows'),[r.initiative,`${label}（確率ではない）`,target,'—',[yen(r.scenarios[k].outputs[target]),'num'],'—','—','—'],{initiative:r.initiative,scenario:k});
  const top=Object.entries(r.sensitivity.values).sort((p,q)=>Math.abs(q[1])-Math.abs(p[1])).slice(0,3).map(([v,rho])=>`${v} ${fmt(rho)}`).join(' / ');
  row($('c-rows'),[r.initiative,'感度（順位相関・観測上の関連）',target,top,'—','—','—','—'],{initiative:r.initiative,sensitivity:'1'});
 }
 for(const a of x.assumptionChanges)row($('c-rows'),[a.initiative,`前提変更: ${a.description}`,target,`平均の変化 ${yen(a.mean.change)}`,'—','—','—','—']);
 $('c-status').textContent=`${x.id} / 同一時点: ${x.asOf.join(', ')||'前提のみ'} / 定義: ${JSON.stringify(x.definitions)} / 目標: ${target} ≥ ${yen(x.target.value)}${x.stale?' / 入力が更新されたため古い比較です':''}`;
 $('c-causal').textContent=x.interpretation.note;
}
$('c-run').onclick=()=>guard(async()=>{
 const [output,value]=$('c-target').value.split('=');
 const x=await api('scenarioCompare',{id:$('c-id').value.trim(),scope:corporate(),initiatives:csv($('c-jobs').value).map(p=>{const [initiative,job]=p.split('=').map(v=>v.trim());return {initiative,job};}),outputs:csv($('c-outputs').value),target:{output:output.trim(),value:Number(value)}});
 renderComparison(x);$('d-comparison').value=x.id;$('target').value=x.id;await show(x.id);
},'比較しました');

// --- ENT-2405 decisions -------------------------------------------------------------------
function renderDecision(x){
 $('d-reflections').replaceChildren();row($('d-reflections'),['反映先','状態','変更案']);
 for(const o of Object.values(x.reflection))row($('d-reflections'),[o.target==='budget'?'予算変更案':'人員計画変更案',o.state+(o.code?`（${o.code}）`:'')+(o.duplicate?'（重複イベント・作成済み）':''),o.proposal??'—'],{target:o.target});
 $('d-status').textContent=`${x.id} / 状態: ${states[x.state]??x.state} / 施策: ${x.content.choice} / 担当: ${x.content.owner}${x.approval?` / 承認: ${x.approval.by.actor}`:''}`;
}
$('d-propose').onclick=()=>guard(async()=>{
 const changes={};if($('d-budget').value.trim())changes.budget={budget:$('d-budget').value.trim(),lines:[{key:$('d-line').value.trim(),field:'units',value:Number($('d-units').value)}]};
 if($('d-hires').value.trim())changes.headcount={additions:[{business:'biz-saas',skill:'engineer',count:Number($('d-hires').value),from:'2027-01'}]};
 const x=await api('decisionPropose',{id:$('d-id').value.trim(),scope:corporate(),comparison:$('d-comparison').value.trim(),choice:$('d-choice').value.trim(),basis:$('d-basis').value,constraints:$('d-constraint').value.trim()?[$('d-constraint').value]:[],risks:$('d-risk').value.trim()?[$('d-risk').value]:[],owner:$('d-owner').value.trim(),changes});
 renderDecision(x);$('target').value=x.id;await show(x.id);
},'決定を起案しました');
const decisionAct=(op,done,body={})=>guard(async()=>{const id=$('d-id').value.trim(),cur=await api('planRead',{id});renderDecision(await api(op,{id,...(op==='decisionApprove'?{revision:cur.revision}:{}),...body}));await show(id);},done);
$('d-approve').onclick=()=>decisionAct('decisionApprove','承認しました');
$('d-reflect').onclick=()=>decisionAct('decisionReflect','変更案に反映しました');
$('d-cancel').onclick=()=>decisionAct('decisionCancel','取り消しました',{reason:'画面から取消'});
$('d-acceptance').onclick=()=>guard(async()=>{
 const a=await api('planAcceptance',{decision:$('d-id').value.trim(),...($('d-forecast').value.trim()?{forecast:$('d-forecast').value.trim()}:{})});$('d-scopes').replaceChildren();
 row($('d-scopes'),['モデル評価',a.modelEvaluation.complete?'評価済み':'未完了',a.modelEvaluation.jobs.map(j=>`${j.initiative}:${states[j.state]??j.state}${j.reproduced?'・再現確認済み':''}`).join(' / ')+(a.modelEvaluation.forecast?` / 予測 ${a.modelEvaluation.forecast.id}:${states[a.modelEvaluation.forecast.state]??a.modelEvaluation.forecast.state}`:'')],{scope:'model'});
 row($('d-scopes'),['業務受入',states[a.businessAcceptance.state]??a.businessAcceptance.state,`採用 ${a.businessAcceptance.choice} / 承認 ${a.businessAcceptance.approvedBy??'未承認'}`],{scope:'business'});
 row($('d-scopes'),['本番接続','未接続',a.productionConnection.note],{scope:'production'});row($('d-scopes'),['独立レビュー','未完了',a.independentReview.note],{scope:'review'});
 $('d-status').textContent=`${a.decision} / 全体: ${a.complete?'完了':'未完了（独立レビュー待ち）'}`;
},'受入状況を表示しました');

// --- ENT-2406 rolling forecasts -------------------------------------------------------------
function renderRolling(x){
 $('w-status').textContent=`${x.id} / 有効性: ${states[x.state]??x.state} / 予測回数 ${x.snapshots.length} / 最新の理由: ${x.snapshots.at(-1).reasons.map(r=>r.check).join(', ')||'なし'}`;
 $('w-reviews').replaceChildren();for(const v of x.reviews){const li=document.createElement('li');li.textContent=`${v.id} ${states[v.state]??v.state} 担当 ${v.owner} 理由 ${v.reasons.join(', ')}${v.resolution?' 対応: '+v.resolution:''}`;$('w-reviews').append(li);}
}
$('w-roll').onclick=()=>guard(async()=>{
 const id=$('w-id').value.trim();let x;try{x=await api('planRead',{id});}catch(error){if(error.message!=='NOT_FOUND')throw error;}
 x=x?await api('forecastRoll',{id,asOf:$('w-asof').value.trim()}):await api('forecastRoll',{id,scope:corporate(),model:$('w-model').value.trim(),asOf:$('w-asof').value.trim(),owner:$('w-owner').value.trim()});
 renderRolling(x);$('target').value=id;await show(id);
},'見込を再計算しました');
$('w-compare').onclick=()=>guard(async()=>{
 const id=$('w-id').value.trim(),c=await api('forecastCompare',{id});$('w-rows').replaceChildren();
 for(const s of c.bySnapshot)for(const r of s.rows)row($('w-rows'),[s.asOf,`${Object.keys(r.entity).sort().map(n=>r.entity[n]).join('/')} ${r.period}`,[fmt(r.predicted),'num'],[fmt(r.actual),'num'],[pct(r.ape),'num'],r.covered?'区間内':'区間外'],{snapshot:String(s.snapshot)});
 for(const d of c.decisions)row($('w-rows'),[`決定 ${d.decision}`,`${d.initiative} ${d.period}`,[fmt(d.expected),'num'],[fmt(d.actual),'num'],[fmt(d.difference),'num'],d.withinInterval?'区間内':'区間外'],{decision:d.decision});
 renderRolling(await api('planRead',{id}));
},'予測時点別に比較しました');

await guard(async()=>{
 const response=await fetch('/session');if(!response.ok)return;session=await response.json();$('identity').textContent='ログイン中: '+session.actor;$('workspace').hidden=false;
 $('q-asof').value=new Date().toISOString();$('q-artifact').value='ds-'+crypto.randomUUID().slice(0,8);
 $('m-id').value='model-'+crypto.randomUUID().slice(0,8);$('m-spec').value=JSON.stringify(MODEL_TEMPLATE,null,1);$('j-id').value='job-'+crypto.randomUUID().slice(0,8);
 $('b-id').value='b-'+crypto.randomUUID().slice(0,8);$('b-drivers').value='biz-saas,prod-basic,smb,1500,9800,0.97,2500,6,650000\nbiz-saas,prod-pro,enterprise,500,29800,0.98,9000,3,700000';
 $('r-plan').value=JSON.stringify({from:'2026-11',to:'2027-03',demands:[{initiative:'ini-hire-early',skill:'engineer',hours:400,from:'2026-12',to:'2027-03'}],assignments:[]},null,1);$('b-owner').value=session.actor;$('v-id').value='var-'+crypto.randomUUID().slice(0,8);$('r-id').value='rp-'+crypto.randomUUID().slice(0,8);$('c-id').value='cmp-'+crypto.randomUUID().slice(0,8);$('d-id').value='dec-'+crypto.randomUUID().slice(0,8);$('d-owner').value=session.actor;$('w-owner').value=session.actor;$('w-asof').value=new Date().toISOString();
 $('f-decl').value='decl-'+crypto.randomUUID().slice(0,8);$('f-id').value='fc-'+crypto.randomUUID().slice(0,8);$('f-train-to').value='2025-06';$('f-valid-to').value='2025-12';
});
