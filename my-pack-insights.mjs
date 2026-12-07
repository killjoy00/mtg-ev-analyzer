import {openCardViewer,faceIndicatorMarkup} from './card-viewer.mjs?v=2';
import {escapeHtml as esc} from './html.mjs';
import {safeCardImageUrl} from './card-image-policy.mjs';
import {loadMyInsights,firstPartyAuthEnabled,ensurePackSession,storedAccountToken} from './growth-api.mjs';

let generation=0;
const mounted=new WeakMap();
const ENVIRONMENTS=[['mixed','Mixed sets'],['latest','Latest Set'],['powered-cube','Powered Cube']];
const PERIODS=[['all','All available'],['90d','Last 90 days'],['365d','Last year']];
const score=v=>v===null||v===undefined?'Not enough to average':Number(v).toFixed(1);
const number=v=>Number(v||0).toLocaleString('en-US');
const INSIGHTS_SET_NAMES=Object.freeze({"stx":"Strixhaven: School of Mages","mid":"Innistrad: Midnight Hunt","vow":"Innistrad: Crimson Vow","neo":"Kamigawa: Neon Dynasty","snc":"Streets of New Capenna","hbg":"Alchemy Horizons: Baldur's Gate","dmu":"Dominaria United","bro":"The Brothers' War","one":"Phyrexia: All Will Be One","sir":"Shadows over Innistrad Remastered","mom":"March of the Machine","ltr":"The Lord of the Rings: Tales of Middle-earth","woe":"Wilds of Eldraine","lci":"The Lost Caverns of Ixalan","ktk":"Khans of Tarkir","mkm":"Murders at Karlov Manor","otj":"Outlaws of Thunder Junction","mh3":"Modern Horizons 3","blb":"Bloomburrow","sos":"Secrets of Strixhaven","dsk":"Duskmourn: House of Horror","fdn":"Foundations","pio":"Pioneer Masters","dft":"Aetherdrift","tdm":"Tarkir: Dragonstorm","fin":"Final Fantasy","eoe":"Edge of Eternities","tla":"Avatar: The Last Airbender","hob":"The Hobbit","msh":"Marvel Super Heroes","tmt":"Teenage Mutant Ninja Turtles","ecl":"Lorwyn Eclipsed","fra":"Reality Fracture","trk":"Star Trek","powered-cube":"Powered Cube"});
const readableSet=id=>INSIGHTS_SET_NAMES[String(id||'').toLowerCase()]||String(id||'Unknown set').toUpperCase();
function highlightExplanation(row) {
  if(row.trophy_match)return 'You matched the trophy pick.';
  const evidence=row.reason_evidence||{};
  if(row.reason_code==='saved-support-gap'&&typeof evidence.leader_id==='string'&&
    typeof evidence.leader_name==='string'&&evidence.leader_name.trim()&&
    evidence.leader_id!==(row.preview?.selected?.id||'')){
    return evidence.leader_is_trophy===1||Boolean(row.preview?.trophy?.id&&evidence.leader_id===row.preview.trophy.id)
      ?'The model rated the trophy pick higher than yours.'
      :(evidence.leader_is_trophy===0||row.preview?.trophy?.id)
        ?'The model rated '+evidence.leader_name+' highest, but the trophy drafter took another card.'
        :'The model rated '+evidence.leader_name+' higher than yours.';
  }
  return 'You chose a different card.';
}
function safeFinding(data) {
  const finding=data.leading_finding;
  if(data.comparison_contract!=='compatible-source-groups-v1'||!['progress','pick-depth'].includes(finding?.id))return null;
  const examples=[...(data.highlights?.best||[]).slice(0,3),...(data.highlights?.misses||[]).slice(0,3)];
  return examples.some(row=>row.finding_context)?finding:null;
}
export function insightLocalRange(value,legacyFrom=value?.from,legacyTo=value?.to) {
  const format=iso=>{
    if(typeof iso!=='string')return null;
    const dt=new Date(iso);
    return Number.isFinite(dt.getTime())?dt.toLocaleString(undefined,
      {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):null;
  };
  const first=format(value?.from_at),last=format(value?.to_at);
  return first&&last?first+' to '+last:
    legacyFrom&&legacyTo?(legacyFrom===legacyTo?legacyTo:legacyFrom+' to '+legacyTo):
    String(legacyTo||legacyFrom||value?.date||'');
}

export function invalidateMyPackInsights(){generation+=1;}

function shortInsightDate(iso) {
  if(typeof iso!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(iso))return String(iso||'');
  const month=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(iso.slice(5,7))-1];
  return month?month+' '+Number(iso.slice(8,10)):'';
}
function shortInsightRange(value) {
  const local=stamp=>{
    const date=new Date(stamp);
    return Number.isFinite(date.getTime())?
      date.toLocaleDateString(undefined,{month:'short',day:'numeric'}):null;
  };
  const from=(value?.from_at&&local(value.from_at))||shortInsightDate(value?.from);
  const to=(value?.to_at&&local(value.to_at))||shortInsightDate(value?.to);
  return from===to?from:from+'–'+to;
}
function periodLabel(key){return PERIODS.find(x=>x[0]===key)?.[1]||'All available';}
function labelOf(env){return ENVIRONMENTS.find(x=>x[0]===env)?.[1]||env;}
function rowText(row,label) {
  return label+': '+row.count+' picks included; '+(row.average_score===null?'not enough to average':row.average_score.toFixed(1)+' average points');
}
function barRows(rows,{labelKey='label',valueLabel='picks'}={}) {
  if(!rows.length)return '<p class="my-pack-empty">No picks to show in this group yet.</p>';
  return '<div class="my-insights-bars">'+rows.map(row=>{
    const label=String(row[labelKey]||row.value||row.band||'');
    const avg=row.average_score;
    const pct=avg===null?0:Math.max(0,Math.min(100,Number(avg)));
    return '<div class="my-insights-bar" aria-label="'+esc(rowText(row,label))+'">'+
      '<div class="my-insights-bar-head"><strong>'+esc(label)+'</strong><span>'+
      (avg===null?'<em>Average after 5 picks</em>':score(avg)+' / 100')+'</span></div>'+
      '<div class="my-insights-track" aria-hidden="true"><i style="width:'+pct+'%"></i></div>'+
      '<small>'+number(row.count)+' '+esc(valueLabel)+'</small></div>';
  }).join('')+'</div>';
}

function formatsMarkup(rows,current) {
  return '<div class="my-insights-formats">'+rows.map(row=>'<article class="my-insights-format'+
    (row.environment===current?' is-current':'')+'" aria-label="'+esc(rowText(row,row.label))+'">'+
    '<span>'+esc(row.label)+'</span><strong>'+(row.average_score===null?'—':score(row.average_score))+'</strong>'+
    '<small>'+number(row.count)+' picks'+(row.average_score===null?' · need 5 to average':' · average / 100')+'</small></article>').join('')+
    '</div><p class="my-insights-note">The card pools are different across formats, so higher scores in one don’t necessarily mean you’re better at it.</p>';
}

function progressMarkup(result) {
  if(!result.progress)return '<p class="my-pack-empty">Once you have enough history, this compares your recent picks with your earlier ones.</p>';
  const p=result.progress;
  return '<div class="my-insights-progress">'+
    '<div><span>Previous 40 picks</span><strong>'+score(p.previous.average_score)+'</strong><small>'+esc(p.previous.from)+' to '+esc(p.previous.to)+'</small></div>'+
    '<div><span>Most recent 40 picks</span><strong>'+score(p.recent.average_score)+'</strong><small>'+esc(p.recent.from)+' to '+esc(p.recent.to)+'</small></div></div>'+
    '<p class="my-insights-note">Difference: '+(p.delta>0?'+':'')+Number(p.delta).toFixed(1)+' points.</p>';
}
function monthMarkup(rows) {
  if(!rows.length)return '<p class="my-pack-empty">Play at least 10 picks in a month to see your average. Months follow Pacific time.</p>';
  return '<div class="my-insights-months">'+rows.map(row=>
    '<div class="my-insights-month"><span>'+esc(row.month)+'</span><strong>'+
    (row.average_score===null?'—':score(row.average_score))+'</strong><small>'+
    number(row.count)+' picks'+(row.average_score===null?' · fewer than 10':'')+'</small></div>'
  ).join('')+'</div>';
}
// The private API owns the identity and evidence rules; the browser is purely
// a presenter. Unknown/older API revisions retain the original Insights UI.
function dnaMarkup(data) {
  const dna=data.drafting_dna;
  if(!dna)return '<section class="my-pack-card my-insights-wide my-insights-dna"><h2>Your pick patterns</h2>'+
    '<p class="my-insights-note">Couldn’t load your pick patterns. Try again.</p></section>';
  const traits=[dna.primary,...(dna.secondary||[])].filter(t=>t?.status==='qualified');
  const distinct=[...new Map(traits.map(t=>[t.id,t])).values()];
  const traitHtml=distinct.length?'<div class="my-insights-qualified-traits">'+distinct.map(trait=>
    '<div class="my-insights-qualified-trait"><strong>'+esc(trait.title)+'</strong><p>'+esc(trait.summary)+'</p>'+
    '<details><summary>Why this fits</summary><p>'+number(trait.supporting_decisions)+' picks included in this pattern.</p>'+
    '<ul>'+(trait.evidence||[]).map(e=>'<li>'+esc(e.label)+': '+esc(String(e.value))+'</li>').join('')+
    '</ul></details></div>').join('')+'</div>':
    '<p class="my-insights-note">No clear pick pattern to show yet.</p>';
  const choices=(data.card_choices?.choices||[]).filter(c=>c.status==='ready');
  const choiceHtml=choices.length?'<details class="my-insights-choice-disclosure"><summary>Card type and rarity counts</summary>'+
    '<p class="my-insights-note">These counts include only packs with competitive options in both categories, known card details, and the same scoring version. They don’t cover every pick or prove what you prefer.</p>'+
    choices.map(v=>{
      const isType=v.id==='card-type',count=number(v.selected?.[isType?'creature':'rare-mythic']||0);
      return '<div class="my-insights-choice-fact"><span>'+esc(isType?'Creature choices':'Rare or mythic choices')+
        '</span><strong>'+count+' of '+number(v.opportunities)+' qualifying picks</strong>'+
        '<details><summary>Examples and counts</summary><p>'+esc(v.summary||'')+'</p>'+
        '<p>Competitive options: '+Object.entries(v.availability||{}).map(([k,n])=>esc(k)+': '+number(n)).join(' · ')+
        '. Your picks: '+Object.entries(v.selected||{}).map(([k,n])=>esc(k)+': '+number(n)).join(' · ')+'.</p>'+
        (v.examples||[]).map(e=>'<button type="button" class="my-insights-example" data-insights-review data-session="'+
          esc(e.session_id)+'" data-round="'+Number(e.round)+'" data-puzzle="'+esc(e.puzzle_id)+'">'+
          esc(e.selected_name||'Pick')+' · '+esc(readableSet(e.set_id))+' · Original draft: P1P'+Number(e.pick_number)+
          ' · '+esc(shortInsightDate(e.date))+'</button>').join('')+'</details></div>';
    }).join('')+'</details>':'';
  return '<section class="my-pack-card my-insights-wide my-insights-dna">'+
    '<div class="my-card-heading"><h2>Your pick patterns</h2><span>Recent picks across all formats</span></div>'+
    traitHtml+choiceHtml+
    '<details class="my-insights-dna-method"><summary>How this works</summary>'+
    '<p class="my-insights-note">'+number(dna.eligible_decisions)+' picks included, whatever the Format and time filters are set to. Each pick counts once, even if you play it again. Only recent runs are included, so older picks may be missing.</p>'+
    '<p class="my-insights-note">'+esc(dna.note||'')+'</p>'+
    (data.card_choices?'<p class="my-insights-note">'+esc(data.card_choices.note||'')+'</p>':'')+
    '</details></section>';
}
export function safeCardImage(url) {return safeCardImageUrl(url);}
function cardVisual(card,label,enlarge=false) {
  const safe=safeCardImage(card?.image_url);
  const visual='<div class="my-insights-art">'+(safe
    ?'<img src="'+esc(safe)+'" alt="'+esc(card?.name||label)+'" loading="lazy">'
    :'<span role="img" aria-label="Artwork unavailable for '+esc(card?.name||label)+'">No art</span>')+'</div>';
  return enlarge?'<button type="button" class="my-insights-card-zoom" data-insights-card="'+esc(card?.id||'')+'" aria-label="Enlarge '+esc(card?.name||label)+'">'+visual+faceIndicatorMarkup(card)+'</button>':visual;
}
function highlightCards(rows,kind,expanded=false,showFinding=false) {
  if(!rows?.length)return '<p class="my-pack-empty">No '+(kind==='misses'?'picks to revisit':'high-scoring picks')+
    ' in this view.</p>';
  return '<div class="my-insights-card-row">'+rows.map((row,index)=>{
    const pick=row.preview?.selected,trophy=row.preview?.trophy,featured=index===0&&!expanded;
    const name=pick?.name||row.selected_name||'Card name unavailable';
    const trophyName=trophy?.name||row.historical_name||'Card name unavailable';
    const art='<div class="my-insights-pick-art"><div><strong>Your pick</strong>'+cardVisual(pick,name)+'</div>'+
      '<div><strong>Trophy pick</strong>'+cardVisual(trophy,trophyName)+'</div></div>';
    return '<article class="my-insights-pick'+(featured?' is-featured':' is-compact')+'"'+
      (index>=3&&!expanded?' hidden data-insights-extra="'+kind+'"':'')+'>'+
      art+'<div class="my-insights-pick-info"><div class="my-insights-pick-names">'+
      '<span>Your pick: <strong>'+esc(name)+'</strong></span>'+
      '<span>Trophy pick: <strong>'+esc(trophyName)+'</strong></span></div>'+
      '<small>'+esc(readableSet(row.set_id))+' · Original draft: P1P'+Number(row.pick_number)+' · '+
       esc(shortInsightDate(row.date))+' · Score '+number(row.score)+'/100</small>'+
      (showFinding&&row.finding_context?'<small class="my-insights-context">'+esc(row.finding_context)+'</small>':'')+
      '<p class="my-insights-reason">'+esc(highlightExplanation(row))+'</p>'+
      '<button type="button" class="button secondary" data-insights-review data-session="'+esc(row.session_id)+'"'+
      ' data-round="'+Number(row.round)+'" data-puzzle="'+esc(row.puzzle_id)+'">Review pick</button></div></article>';
  }).join('')+'</div>';
}
function highlightsMarkup(data) {
  if(!data.highlights)return '<section class="my-pack-card my-insights-wide my-insights-highlights">'+
    '<h2>Picks to review</h2><p class="my-insights-note">Couldn’t load examples from your saved picks. Try again.</p></section>';
  const selected=data.highlights.misses?.length?'misses':'best';
  const more=kind=>data.highlights?.[kind]?.length>3||data.highlights.has_more?.[kind]
    ?'<button type="button" class="button secondary" data-insights-more="'+kind+'" data-insights-page2="'+String(Boolean(data.highlights.has_more?.[kind]))+'">See more picks</button>':'';
  const finding=safeFinding(data);
  const lead=finding?'<p class="my-insights-leading">'+esc(finding.text)+
    ' <small>These examples illustrate the comparison; they don’t prove its cause.</small></p>':
    '<p class="my-insights-note">Open a pick to see the full pack and the trophy drafter’s earlier picks.</p>';
  return '<section class="my-pack-card my-insights-wide my-insights-highlights"><div class="my-card-heading">'+
    '<h2>Picks to review</h2></div>'+
    lead+'<div role="tablist" aria-label="Pick examples" class="my-insights-highlight-tabs">'+
      '<button type="button" role="tab" id="my-insights-misses-tab" aria-selected="'+(selected==='misses')+
      '" aria-controls="my-insights-misses-panel" tabindex="'+(selected==='misses'?0:-1)+
      '" data-insights-tab="misses">Picks to revisit</button>'+
      '<button type="button" role="tab" id="my-insights-best-tab" aria-selected="'+(selected==='best')+
      '" aria-controls="my-insights-best-panel" tabindex="'+(selected==='best'?0:-1)+
      '" data-insights-tab="best">High-scoring picks</button></div>'+
    '<div id="my-insights-misses-panel" role="tabpanel" aria-labelledby="my-insights-misses-tab"'+
      (selected==='misses'?'':' hidden')+'>'+
      highlightCards(data.highlights.misses,'misses',false,Boolean(finding))+more('misses')+'</div>'+
    '<div id="my-insights-best-panel" role="tabpanel" aria-labelledby="my-insights-best-tab"'+
      (selected==='best'?'':' hidden')+'>'+
      highlightCards(data.highlights.best,'best',false,Boolean(finding))+more('best')+'</div>'+
    '<details class="my-insights-how"><summary>How scores work</summary>'+
    '<p>Match the trophy drafter for 100 points. Other picks earn up to 95 points, depending on how strongly the model supports them relative to its top pick. Each pick keeps the score it earned when you played it.</p>'+
    '<p>Each pick counts once, even if you play it again.</p></details></section>';
}
function journeyMarkup(data) {
  const journey=data.journey;
  if(!journey)return '<section class="my-pack-card my-insights-wide my-insights-journey">'+
    '<div class="my-card-heading"><h2>Your scores over time</h2></div>'+
    progressMarkup(data)+'<details><summary>More score details</summary><h3>Monthly scores</h3>'+
    monthMarkup(data.months||[])+'</details></section>';
  const windows=journey.windows||[],compatible=journey.progress_compatible!==false;
  const versionBoundary=new Set(windows.map(w=>w.cohort)).size>1;
  // Dated rows, newest last, with a note wherever scoring or the card pool
  // changed. Rows read better than an unlabeled mini chart and don't imply a trend.
  const chart=windows.length?'<ol class="my-insights-journey-timeline" aria-label="Score averages over time">'+
    windows.map((w,i)=>(i>0&&windows[i-1].cohort!==w.cohort?
      '<li class="my-insights-journey-break" role="note">Scoring or card pool changed. The groups on either side aren’t directly comparable.</li>':'')+
      '<li class="my-insights-journey-point" aria-label="'+
      esc(insightLocalRange(w)+', '+w.count+' picks, average '+(w.average_score??'unavailable')+
      ' out of 100'+(w.complete?'':' incomplete group'))+'">'+
      '<span><b>'+esc(shortInsightRange(w))+'</b><small>'+w.count+' picks'+(w.complete?'':' · partial')+'</small></span>'+
      '<strong>'+esc(w.average_score==null?'—':score(w.average_score)+' / 100')+'</strong></li>').join('')+
    '</ol>':'<p class="my-pack-empty">Your score history will appear as you play.</p>';
  const change=data.progress?.delta;
  const progress=compatible&&data.progress?'<p class="my-insights-journey-summary">Your last 40 picks averaged '+
    score(data.progress.recent.average_score)+'/100, '+
    (change===0?'the same as':(change>0?'up ':'down ')+score(Math.abs(change))+' points from')+
    ' the previous 40 ('+score(data.progress.previous.average_score)+'/100).</p>':'';
  const warning=!compatible||versionBoundary?
    '<p class="my-insights-journey-warning" role="note">Scoring or the card pool changed, so earlier and later scores aren’t directly comparable.</p>':'';
  const milestones=(journey.milestones||[]).map(m=>'<li>'+esc(m.text)+' · '+esc(insightLocalRange(m,m.date,m.date))+'</li>').join('');
  return '<section class="my-pack-card my-insights-wide my-insights-journey">'+
    '<div class="my-card-heading"><h2>Your scores over time</h2><span>40-pick groups · Average points out of 100</span></div>'+
    warning+progress+chart+
    '<p class="my-insights-note">A higher average doesn’t necessarily mean you’re drafting better. You’re seeing different picks each time.</p>'+
    '<details class="my-insights-journey-details"><summary>More score details</summary>'+
    '<p class="my-insights-note">'+esc(journey.note||'')+
    ' Partial groups are shown with their actual pick counts.</p>'+
    (journey.total_windows>windows.length?'<p class="my-insights-note">Showing the latest '+
      windows.length+' of '+journey.total_windows+' groups.</p>':'')+
    '<ol>'+windows.map(w=>'<li>'+esc(insightLocalRange(w))+' · '+w.count+' picks · '+
      (w.complete?'complete':'partial')+' · '+score(w.average_score)+'/100</li>').join('')+'</ol>'+
    (!compatible?'<p>These picks can’t be compared fairly because the scoring or card pool changed.</p>':
      '<h3>Last 40 versus previous 40</h3>'+progressMarkup(data))+
    (milestones?'<h3>Milestones</h3><ol class="my-insights-milestones">'+milestones+'</ol>':'')+
    '<h3>Pacific calendar months</h3>'+monthMarkup(data.months||[])+'</details></section>';
}
function lockedDecisionMarkup(value) {
  const chosen=value.selected,trophy=value.trophy,pack=value.candidates||[],pool=value.prior_picks||[];
  const figure=(card,label)=>'<figure>'+cardVisual(card,label,true)+'<figcaption>'+esc(card?.name||'Card name unavailable')+'</figcaption></figure>';
  return '<section class="my-insights-locked-pack" aria-label="Read-only pack review">'+
    '<div class="my-card-heading"><h3>Review pick</h3><button type="button" class="button secondary" data-insights-close>Close</button></div>'+
    '<p class="my-insights-note">'+esc(readableSet(value.set_id))+' · Original draft: P1P'+Number(value.pick_number)+
      ' · Score '+number(value.score)+'/100 · '+esc(shortInsightDate(value.answered_at))+'</p>'+
    '<p class="my-insights-review-question">Which card fits this pool?</p>'+
    '<div class="my-insights-review-context"><div><h4>Your pick and the trophy pick</h4>'+
      '<div class="my-insights-locked-choices"><div><strong>Your pick</strong>'+figure(chosen,'Your pick')+'</div>'+
      '<div><strong>Trophy pick</strong>'+figure(trophy,'Trophy pick')+'</div></div></div>'+
      '<div><h4>Trophy drafter’s earlier picks</h4>'+
      (pool.length?'<div class="my-insights-original-pool">'+pool.map(c=>figure(c,c.name)).join('')+'</div>':
        '<p class="my-insights-note">Earlier picks aren’t available for this one.</p>')+'</div></div>'+
    '<h4>Full pack</h4><div class="my-insights-original-pack">'+pack.map(c=>
      '<figure>'+cardVisual(c,c.name,true)+'<figcaption>'+esc(c.name)+
      (c.id===chosen?.id?' · Your pick':'')+(c.id===trophy?.id?' · Trophy pick':'')+'</figcaption></figure>'
    ).join('')+'</div>'+
    '<details class="my-insights-original-analysis"><summary>Other card scores</summary>'+
      '<ol>'+((value.ranking||[]).filter(r=>r.score!=null).map(r=>'<li>'+esc(r.name)+
      ': '+number(r.score)+'/100'+(r.id===chosen?.id?' · Your pick':'')+
      (r.id===trophy?.id?' · Trophy pick':'')+'</li>').join(''))+'</ol></details>'+
    (value.trophy_drafter?.record?'<p class="my-insights-note">Draft record: '+esc(value.trophy_drafter.record)+'.</p>':'')+
    (value.trophy_drafter?.win_rate!=null?'<p class="my-insights-note">The trophy drafter’s overall game win rate was about '+
      esc(String(value.trophy_drafter.win_rate))+'%; that is not this card’s win rate.</p>':'')+'</section>';
}
async function loadSavedInsightDecision({session_id,round,puzzle_id}) {
  const base=String(window.PACK1_API?.growthUrl||window.PACK1_API?.url||'').replace(/\/$/,'');
  if(!/^https:\/\//.test(base))throw Error('Couldn’t load Insights. Try again.');
  const params=new URLSearchParams({session_id,round:String(round),puzzle_id});
  const headers={};
  if(!firstPartyAuthEnabled()){
    headers.authorization='Bearer '+await ensurePackSession();
    const auth=storedAccountToken();
    if(auth)headers['x-pack1-auth-session']=auth;
  }
  const response=await fetch(base+'/v1/profile/insights/decision?'+params.toString(),{
    method:'GET',headers,credentials:firstPartyAuthEnabled()?'include':'omit',signal:AbortSignal.timeout(20000),
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Error(result.error||'Couldn’t load that pick.');
  return result;
}
function bindInsightCards(root,state,ticket,gen) {
  const current=()=>gen===generation&&ticket===state.ticket&&root.isConnected;
  const dialog=root.querySelector('#my-insights-decision-dialog');
  const dialogBody=dialog?.querySelector('[data-insights-dialog-body]');
  const tabButtons=[...root.querySelectorAll('[data-insights-tab]')];
  function chooseTab(button,focus=false){
    const chosen=button.dataset.insightsTab;
    tabButtons.forEach(other=>{
      const active=other===button;
      other.setAttribute('aria-selected',String(active));
      other.tabIndex=active?0:-1;
    });
    for(const panel of ['best','misses']){
      const el=root.querySelector('#my-insights-'+panel+'-panel');
      if(el)el.hidden=panel!==chosen;
    }
    state.viewTicket=(state.viewTicket||0)+1;
    if(dialog?.open)dialog.close();
    if(focus)button.focus();
  }
  tabButtons.forEach((button,index)=>{
    button.addEventListener('click',()=>chooseTab(button));
    button.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();
      const next=event.key==='Home'?0:event.key==='End'?tabButtons.length-1:
        (index+(event.key==='ArrowRight'?1:-1)+tabButtons.length)%tabButtons.length;
      chooseTab(tabButtons[next],true);
    });
  });
  const bindReviews=scope=>scope.querySelectorAll('[data-insights-review]').forEach(button=>{
    if(button.dataset.insightsBound)return;
    button.dataset.insightsBound='1';
    button.addEventListener('click',async()=>{
      if(!dialog||!dialogBody||!current())return;
      state.returnFocus=button;
      const viewTicket=(state.viewTicket=(state.viewTicket||0)+1);
      dialogBody.innerHTML='<p role="status">Loading your pick…</p>'+
        '<button type="button" class="button secondary" data-insights-close>Close</button>';
      dialogBody.querySelector('[data-insights-close]')?.addEventListener('click',()=>dialog.close());
      if(typeof dialog.showModal==='function')dialog.showModal();
      else dialog.setAttribute('open','');
      try{
        const response=await loadSavedInsightDecision({session_id:button.dataset.session,
          round:Number(button.dataset.round),puzzle_id:button.dataset.puzzle});
        if(!current()||viewTicket!==state.viewTicket||!dialog.open)return;
        dialogBody.innerHTML=lockedDecisionMarkup(response);
        const cards=[...(response.candidates||[]),...(response.prior_picks||[]),response.selected,response.trophy].filter(Boolean);
        dialogBody.querySelectorAll('[data-insights-card]').forEach(button=>{button.onclick=()=>openCardViewer(cards.find(card=>card.id===button.dataset.insightsCard));});
        dialogBody.querySelector('[data-insights-close]')?.addEventListener('click',()=>dialog.close());
        dialogBody.querySelector('[data-insights-close]')?.focus({preventScroll:true});
      }catch{
        if(current()&&viewTicket===state.viewTicket&&dialog.open)
          dialogBody.innerHTML='<p role="alert">Couldn’t load that pick. Close it and try again.</p>'+
            '<button type="button" class="button secondary" data-insights-close>Close</button>';
        dialogBody.querySelector('[data-insights-close]')?.addEventListener('click',()=>dialog.close());
      }
    });
  });
  bindReviews(root);
  root.querySelectorAll('[data-insights-more]').forEach(button=>button.addEventListener('click',async()=>{
    if(button.disabled||!current())return;
    const kind=button.dataset.insightsMore;
    const panel=root.querySelector('#my-insights-'+kind+'-panel');
    panel?.querySelectorAll('[data-insights-extra]').forEach(el=>{el.hidden=false;});
    if(button.dataset.insightsPage2!=='true'){button.remove();return;}
    // Tab switches and read-only review do not invalidate the owner/filter request.
    button.disabled=true;button.textContent='Loading more picks…';
    try{
      const response=await loadMyInsights({environment:state.environment,period:state.period,page:2});
      if(!current())return;
      const rows=response.highlights?.[kind]||[];
      if(rows.length&&panel){
        button.insertAdjacentHTML('beforebegin',highlightCards(rows,kind,true,Boolean(state.finding)));
        bindReviews(panel);
      }
      button.remove();
    }catch{
      if(current()){button.disabled=false;button.textContent='Retry loading picks';}
    }
  }));
}

export function difficultyMarkup(data) {
  const groups=data.difficulty_by_version||[{version:'legacy',bands:data.difficulty||[],unknown_difficulty:data.unknown_difficulty}];
  return groups.map(group=>
    '<h4>'+esc(({'player-practice-v1':'Player-calibrated Practice','gameplay-risk-v1':'Earlier ratings','support-ratio-v1':'Legacy ratings',legacy:'Earlier ratings'})[group.version]||'Other ratings')+'</h4>'+
    '<p class="my-insights-note">'+(group.version==='player-practice-v1'
      ?'Practice ratings estimate how often players match the trophy pick and how many points they earn.'
      :'“Hard” means the model rated two or more cards similarly. That doesn’t necessarily mean players found the pick difficult.')+'</p>'+
    barRows(group.bands.map(row=>({...row,label:row.band==='unknown'?'Unknown':row.band[0].toUpperCase()+row.band.slice(1)})))+
    (group.unknown_difficulty?'<p class="my-insights-note">'+number(group.unknown_difficulty)+' picks have no rating.</p>':'')).join('');
}

function insightsContent(data) {
  if(data.unlocked!==true)return '<div class="my-insights-grid"><section class="my-pack-card my-insights-wide">'+
    '<h2>Picks to review</h2><p>Play a few more picks in '+esc(labelOf(data.environment))+
    '. '+number(data.eligible_decisions)+' of '+number(data.unlock_at)+
    ' picks included for this view.</p>'+
    '<a class="button primary" href="/?game=draft-run&daily=1">Play today’s Daily</a></section>'+
    dnaMarkup(data)+'</div>';
  const extras=data.comparison_contract==='compatible-source-groups-v1'
    ?(data.observations||[]).filter(x=>['progress','pick-depth'].includes(x.id)&&x.id!==safeFinding(data)?.id):[];
  return '<div class="my-insights-grid">'+highlightsMarkup(data)+dnaMarkup(data)+journeyMarkup(data)+
    '<details class="my-pack-card my-insights-wide my-insights-explore"><summary>Detailed stats</summary>'+
    '<div class="my-insights-explore-content">'+
    '<section><h3>Scores by original draft pick</h3><p class="my-insights-note">These pick numbers come from the original drafts, not the order you saw the questions in Pack One. We show averages once you’ve made at least five picks.</p>'+
      barRows(data.pick_depth||[])+'</section>'+
    '<section><h3>Pick difficulty</h3>'+
      difficultyMarkup(data)+
      '</section>'+
    '<section><h3>Scores by format</h3>'+formatsMarkup(data.formats||[],data.environment)+'</section>'+
    (extras.length?'<section><h3>More comparisons from this format</h3><ul class="my-insights-observations">'+
      extras.map(x=>'<li>'+esc(x.text)+'</li>').join('')+'</ul></section>':'')+
    '<section><h3>How this works</h3><p class="my-insights-note">'+
       esc(data.methodology||'Each pick counts once, even if you play it again. Scores aren’t a skill rating.')+'</p></section>'+
    '</div></details></div>';
}
// The Mixed sets note only applies while that format is selected.
function syncFormatExplainer(root,state) {
  const note=root.querySelector('.my-insights-format-explainer');
  if(note)note.hidden=state.environment!=='mixed';
}
function shell(root,state) {
  root.innerHTML='<div class="my-insights-page">'+
    '<header class="my-insights-heading visually-hidden"><h2>Your picks</h2></header>'+
    '<div class="my-insights-controls" aria-label="Filter pick reviews and score history">'+
      '<label for="my-insights-environment">Format<select id="my-insights-environment">'+ENVIRONMENTS.map(([key,label])=>
        '<option value="'+key+'"'+(state.environment===key?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
      '<label for="my-insights-period">Time<select id="my-insights-period">'+PERIODS.map(([key,label])=>
        '<option value="'+key+'"'+(state.period===key?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
      '<button class="button secondary" type="button" id="my-insights-refresh">Refresh</button>'+
      '<p class="my-insights-format-explainer"'+(state.environment==='mixed'?'':' hidden')+'>Mixed sets is its own format, not a combination of Latest Set and Powered Cube.</p></div>'+
    '<div id="my-insights-result" aria-live="polite"><section class="my-pack-card"><p>Loading your picks…</p></section></div>'+
    '<dialog id="my-insights-decision-dialog" class="my-insights-dialog" aria-label="Review pick">'+
      '<div data-insights-dialog-body></div></dialog></div>';
  const dialog=root.querySelector('#my-insights-decision-dialog');
  dialog?.addEventListener('close',()=>{
    state.viewTicket=(state.viewTicket||0)+1;
    const body=dialog.querySelector('[data-insights-dialog-body]');if(body)body.innerHTML='';
    const prior=state.returnFocus;
    if(prior?.isConnected)prior.focus({preventScroll:true});
    state.returnFocus=null;
  });
  root.querySelector('#my-insights-environment')?.addEventListener('change',event=>{
    state.environment=event.target.value;state.userFiltered=true;syncFormatExplainer(root,state);void refresh(root,state);
  });
  root.querySelector('#my-insights-period')?.addEventListener('change',event=>{
    state.period=event.target.value;state.userFiltered=true;void refresh(root,state);
  });
  root.querySelector('#my-insights-refresh')?.addEventListener('click',()=>void refresh(root,state));
}
async function refresh(root,state) {
  const ticket=++state.ticket,gen=generation;
  const dialog=root.querySelector('#my-insights-decision-dialog');
  if(dialog?.open)dialog.close();
  // Fail closed on owner/session transitions and rejected requests; never retain
  // private DNA from an earlier successfully loaded account.
  if(state.lastGen!==gen){state.lastGen=gen;state.autoMatched=false;}
  // Preserve keyboard focus in filters rather than replacing the whole panel.
  const result=root.querySelector('#my-insights-result');
  if(result)result.innerHTML='<section class="my-pack-card"><p role="status">Loading your picks…</p></section>';
  try {
    const response=await loadMyInsights({environment:state.environment,period:state.period});
    if(gen!==generation||ticket!==state.ticket||!root.isConnected)return;
    if(!state.userFiltered&&!state.autoMatched&&ENVIRONMENTS.some(x=>x[0]===response.default_environment)&&
       response.default_environment!==state.environment){
      state.autoMatched=true;state.environment=response.default_environment;
      const picker=root.querySelector('#my-insights-environment');if(picker)picker.value=state.environment;
      syncFormatExplainer(root,state);
      void refresh(root,state);return;
    }
    const target=root.querySelector('#my-insights-result');
    if(target)target.innerHTML='<p class="my-insights-sample">'+number(response.eligible_decisions)+' picks included · '+
      esc(labelOf(response.environment))+' · '+esc(periodLabel(response.period))+'</p>'+insightsContent(response);
    state.finding=safeFinding(response);
    if(target)bindInsightCards(root,state,ticket,gen);
  } catch {
    if(gen!==generation||ticket!==state.ticket||!root.isConnected)return;
    const target=root.querySelector('#my-insights-result');
    if(target)target.innerHTML='<section class="my-pack-card" role="alert"><h2>Insights unavailable</h2>'+
      '<p>Your Stats and Account settings are still available. Try again to load your picks.</p>'+
      '<button class="button secondary" type="button" id="my-insights-retry">Retry Insights</button></section>';
    root.querySelector('#my-insights-retry')?.addEventListener('click',()=>void refresh(root,state));
  }
}

export function mountMyPackInsights(root){
  if(!root||mounted.has(root))return;
  const state={environment:'mixed',period:'all',ticket:0,userFiltered:false,autoMatched:false,lastGen:generation,viewTicket:0,returnFocus:null};
  mounted.set(root,state);
  shell(root,state);
  void refresh(root,state);
}
