// Elite Custom Practice picker: sets, presets and filters with a live count.
// The catalog is the shared web/native/server contract; the server re-validates
// every request and decides what is playable.
import {FILTER_CATALOG,FILTER_GROUPS,FILTER_PRESETS} from './practice-filter-catalog.mjs?v=1';
import {escapeHtml as esc} from './html.mjs';

const STORAGE_KEY='pack1-custom-practice';
const SEARCH_KIND={'card-search':'card','type-search':'creature-type'};
export const NOT_ENOUGH_PICKS='Not enough picks match these filters. Try removing a filter or choosing more sets.';

const sameFilters=(a,b)=>{
  const ka=Object.keys(a).sort(),kb=Object.keys(b).sort();
  return ka.length===kb.length&&ka.every((k,i)=>k===kb[i]&&[...a[k]].sort().join('\u0000')===[...b[k]].sort().join('\u0000'));
};
const count=n=>Number(n).toLocaleString('en-US');

export function savedCustomPractice(storage=globalThis.localStorage) {
  try{const saved=JSON.parse(storage?.getItem(STORAGE_KEY)||'null');return saved&&typeof saved==='object'?saved:null;}catch{return null;}
}
export function saveCustomPractice(choice,storage=globalThis.localStorage) {
  try{storage?.setItem(STORAGE_KEY,JSON.stringify(choice));}catch{}
}

// Keep only filters the current catalog still offers.
export function knownFilters(raw) {
  const out={};
  for(const [key,values] of Object.entries(raw||{})) {
    const rule=FILTER_CATALOG[key];
    if(!rule||!Array.isArray(values))continue;
    const allowed=rule.options?.map(o=>o.value);
    const kept=values.filter(v=>typeof v==='string'&&v&&(!allowed||allowed.includes(v)));
    if(kept.length)out[key]=rule.choice==='single'?kept.slice(0,1):[...new Set(kept)];
  }
  return out;
}

function optionsMarkup(key,rule,selected) {
  const chosen=new Set(selected[key]||[]);
  if(SEARCH_KIND[rule.choice]) {
    const placeholder=rule.choice==='type-search'?'Search creature types':'Search card names';
    return `<div class="cp-search" data-search="${key}"><input type="search" autocomplete="off" placeholder="${placeholder}" aria-label="${esc(rule.label)}: ${placeholder.toLowerCase()}"><ul class="cp-results" hidden></ul><ul class="cp-chosen">${[...chosen].map(v=>chipMarkup(v)).join('')}</ul></div>`;
  }
  // One choice from a mid-length list: a dropdown. Several choices: checkboxes,
  // never a dropdown (NN/g listbox guidance; GOV.UK select and checkboxes).
  if(rule.choice==='single')return `<select name="${key}" id="cp-${key}"><option value="">Any</option>${rule.options.map(o=>`<option value="${esc(o.value)}" ${chosen.has(o.value)?'selected':''}>${esc(o.label)}</option>`).join('')}</select>`;
  return rule.options.map(o=>`<label><input type="checkbox" name="${key}" value="${esc(o.value)}" ${chosen.has(o.value)?'checked':''}>${esc(o.label)}</label>`).join('');
}
const chipMarkup=value=>`<li><span>${esc(value)}</span><button type="button" data-remove="${esc(value)}" aria-label="Remove ${esc(value)}">×</button></li>`;

function groupMarkup(group,selected) {
  const keys=Object.keys(FILTER_CATALOG).filter(k=>FILTER_CATALOG[k].group===group.id);
  if(!keys.length)return '';
  const active=keys.filter(k=>selected[k]?.length).length;
  return `<details class="cp-group" data-group="${group.id}" ${active?'open':''}><summary>${esc(group.label)}<span data-active>${active?`${active} selected`:''}</span></summary>${keys.map(key=>{
    const rule=FILTER_CATALOG[key];
    const note=rule.note?`<p class="cp-note">${esc(rule.note)}</p>`:'';
    if(rule.choice==='single')return `<div class="cp-filter" data-filter="${key}"><label class="cp-label" for="cp-${key}">${esc(rule.label)}</label>${note}${optionsMarkup(key,rule,selected)}</div>`;
    return `<fieldset class="cp-filter" data-filter="${key}"><legend>${esc(rule.label)}</legend>${note}<div class="cp-options${SEARCH_KIND[rule.choice]?' is-search':''}">${optionsMarkup(key,rule,selected)}</div></fieldset>`;
  }).join('')}</details>`;
}

// Newest sets first, as players look for the latest set.
// Before the filter routes are live, or while sets are being processed, the
// API answers 404 or 503. Both read as an update: filters are off, but
// sets-only runs never depend on them, so the message points to Clear filters.
export const FILTERS_UPDATING='Filters are updating. Clear filters to practice these sets now.';
export const SETS_ONLY_UPDATING='Filters are updating. You can still practice your chosen sets.';
const readinessError=e=>e?.status===404||e?.status===503;
export function filterErrorMessage(error,fallback){return error?.status===404?FILTERS_UPDATING:error?.message||fallback;}
export function orderSets(sets) {
  return [...sets].sort((a,b)=>String(b.release_date??'').localeCompare(String(a.release_date??''))||String(a.set_name??a.set_id).localeCompare(String(b.set_name??b.set_id)));
}

// The Sets row names what's chosen without listing every set.
export function setSummary(names,total) {
  if(!names.length)return 'None chosen';
  if(total>1&&names.length===total)return `All sets (${total})`;
  if(names.length<=2)return names.join(', ');
  return `${names[0]} +${names.length-1} more`;
}

// The line under the summary: what "+N more" covers when it's short enough to read.
export function setNote(names,total,latestOnly) {
  if(latestOnly)return 'Latest set';
  if(!names.length)return 'Choose at least one set.';
  if(names.length>2&&names.length<=4&&names.length<total)return names.slice(1).join(', ');
  return '';
}

export function renderCustomPractice(root,{sets:rawSets,filtersReady=true,api,start,saved=savedCustomPractice()}) {
  const sets=orderSets(rawSets);
  const available=new Set(sets.map(s=>s.set_id));
  const initialSets=(saved?.setIds||[]).filter(id=>available.has(id));
  // Nearly everyone practices the latest set, so it is the default and the
  // page shows the choice, not the whole list. Other sets live in a dialog.
  const latest=sets[0]?.set_id??null;
  const state={setIds:initialSets.length?initialSets:sets.slice(0,1).map(s=>s.set_id),filters:filtersReady?knownFilters(saved?.filters):{},filtersReady,playable:true,countSeq:0};
  root.innerHTML=`<section class="practice-picker custom-practice"><p class="eyebrow">Elite practice</p><h1>Custom Practice</h1><p>Choose your sets, then pick the spots you want to practice. You’ll get eight picks that match.</p>
  <form id="practice-sets" novalidate>
   <div class="cp-setpick" role="group" aria-labelledby="cp-sets-label"><p class="cp-heading" id="cp-sets-label">Sets</p>
    <div class="cp-setpick-row"><div class="cp-setpick-choice"><strong data-set-summary></strong><span data-set-note></span></div>
    <div class="cp-setpick-actions"><button type="button" class="button secondary" data-open-sets aria-haspopup="dialog"></button><button type="button" class="cp-link" data-latest-only hidden>Latest set only</button></div></div>
   </div>
   <div data-rating-update hidden><p>Filters are updating. You can still practice your chosen sets.</p><button type="button" class="button secondary" data-check-filters>Check again</button></div>
   <div class="cp-presets-block"><p class="cp-heading" id="cp-presets-label">Presets</p><div class="cp-presets" role="group" aria-labelledby="cp-presets-label">${FILTER_PRESETS.map(p=>`<button type="button" data-preset="${p.id}" aria-pressed="false">${esc(p.label)}</button>`).join('')}</div></div>
   <div class="cp-groups"><p class="cp-heading">Filters</p>${FILTER_GROUPS.map(g=>groupMarkup(g,state.filters)).join('')}</div>
   <div class="cp-footer"><p class="cp-count" role="status" aria-live="polite"></p><div class="cp-actions"><button type="button" class="button secondary" data-clear>Clear filters</button><button class="button primary" data-start>Start practice</button></div></div>
  </form><p id="run-error" role="alert"></p><a href="/practice/">Back to Practice</a>
  <dialog class="cp-set-dialog" aria-labelledby="cp-set-dialog-title"><div class="cp-dialog-head"><h2 id="cp-set-dialog-title">Choose sets</h2><button type="button" class="cp-dialog-close" data-close-sets aria-label="Close">×</button></div>
   <div class="cp-set-tools"><input type="search" autocomplete="off" placeholder="Search sets" aria-label="Search sets" data-set-search><button type="button" class="button secondary" data-all-sets>All sets</button><button type="button" class="button secondary" data-clear-sets>Clear</button></div>
   <div class="cp-set-scroll"><fieldset class="cp-sets"><legend class="cp-hidden">Sets</legend>${sets.map(s=>`<label data-set-name="${esc(`${s.set_name||''} ${s.set_id}`.toLowerCase())}"><input type="checkbox" name="set" value="${esc(s.set_id)}" ${state.setIds.includes(s.set_id)?'checked':''}><span>${esc(s.set_name||s.set_id.toUpperCase())}</span>${s.set_id===latest?'<span class="cp-tag">Latest</span>':''}</label>`).join('')}</fieldset></div>
   <p class="cp-empty" data-no-sets hidden>No sets match. Try another name.</p>
   <div class="cp-dialog-foot"><span data-chosen-count></span><button type="button" class="button primary" data-close-sets>Done</button></div>
  </dialog></section>`;
  const form=root.querySelector('#practice-sets'),status=root.querySelector('.cp-count'),startButton=root.querySelector('[data-start]'),error=root.querySelector('#run-error');
  let countTimer=null;

  const refreshPresets=()=>{for(const b of root.querySelectorAll('[data-preset]')){const p=FILTER_PRESETS.find(x=>x.id===b.dataset.preset);b.setAttribute('aria-pressed',String(Object.keys(state.filters).length>0&&sameFilters(state.filters,p.filters)));}};
  const refreshGroups=()=>{for(const d of root.querySelectorAll('.cp-group')){const n=[...d.querySelectorAll('[data-filter]')].filter(f=>state.filters[f.dataset.filter]?.length).length;d.querySelector('[data-active]').textContent=n?`${n} selected`:'';}};
  const setStatus=(html,playable)=>{status.innerHTML=html;state.playable=playable;startButton.disabled=!playable;};
  const scheduleCount=()=>{
    clearTimeout(countTimer);error.textContent='';
    const seq=++state.countSeq;
    if(!state.setIds.length){setStatus('Choose at least one set.',false);return;}
    if(!state.filtersReady||!Object.keys(state.filters).length){setStatus('No filters chosen. You’ll get any picks from these sets.',true);return;}
    setStatus('Checking matching picks…',false);
    countTimer=setTimeout(async()=>{
      try{
        const r=await api('/v1/practice-filters/count',{environment:'mixed',setIds:state.setIds,filters:state.filters});
        if(seq!==state.countSeq)return;
        if(r.playable)setStatus(`<strong>${count(r.matchingPicks)} ${r.matchingPicks===1?'pick matches':'picks match'}</strong> these filters.`,true);
        else setStatus(`<strong>${esc(NOT_ENOUGH_PICKS)}</strong>`,false);
      }catch(e){if(seq===state.countSeq){if(readinessError(e))applyReadiness(false);else setStatus(esc(filterErrorMessage(e,'Couldn’t check your filters. Try again.')),false);}}
    },350);
  };
  const nameOf=new Map(sets.map(s=>[s.set_id,s.set_name||s.set_id.toUpperCase()]));
  const dialog=root.querySelector('.cp-set-dialog');
  const latestOnly=()=>state.setIds.length===1&&state.setIds[0]===latest;
  const refreshSets=()=>{
    const names=sets.filter(s=>state.setIds.includes(s.set_id)).map(s=>nameOf.get(s.set_id));
    root.querySelector('[data-set-summary]').textContent=setSummary(names,sets.length);
    root.querySelector('[data-set-note]').textContent=setNote(names,sets.length,latestOnly());
    root.querySelector('[data-open-sets]').textContent=latestOnly()?'Choose other sets':'Change sets';
    root.querySelector('[data-latest-only]').hidden=!latest||latestOnly();
    const n=state.setIds.length;root.querySelector('[data-chosen-count]').textContent=n===1?'1 set chosen':`${n} sets chosen`;
  };
  const changed=()=>{refreshSets();refreshPresets();refreshGroups();scheduleCount();};
  const syncInputs=()=>{
    for(const input of form.querySelectorAll('.cp-filter input[type=checkbox]'))input.checked=(state.filters[input.name]||[]).includes(input.value);
    for(const select of form.querySelectorAll('.cp-filter select'))select.value=state.filters[select.name]?.[0]||'';
    for(const box of root.querySelectorAll('[data-search]'))box.querySelector('.cp-chosen').innerHTML=(state.filters[box.dataset.search]||[]).map(chipMarkup).join('');
    for(const d of root.querySelectorAll('.cp-group'))if([...d.querySelectorAll('[data-filter]')].some(f=>state.filters[f.dataset.filter]?.length))d.open=true;
  };
  const applyReadiness=ready=>{
    state.filtersReady=ready;
    for(const el of [root.querySelector('.cp-presets-block'),root.querySelector('.cp-groups'),root.querySelector('[data-clear]')]){
      el.hidden=!ready;el.style.display=ready?'':'none';
    }
    root.querySelector('[data-rating-update]').hidden=ready;
    if(!ready){state.filters={};syncInputs();}
    changed();
  };
  let readinessSeq=0;
  const checkReadiness=async()=>{
    const seq=++readinessSeq;
    try{
      const r=await api('/v1/practice-sets');
      if(seq===readinessSeq&&root.contains(form)&&(r.filters_ready!==false)!==state.filtersReady)applyReadiness(r.filters_ready!==false);
    }catch(e){if(seq===readinessSeq&&root.contains(form)&&readinessError(e)&&state.filtersReady)applyReadiness(false);}
  };
  root.querySelector('[data-check-filters]').addEventListener('click',checkReadiness);
  const poll=()=>{setTimeout(async()=>{if(!root.contains(form))return;await checkReadiness();if(root.contains(form))poll();},30000);};
  const setValues=(key,values)=>{if(values.length)state.filters[key]=values;else delete state.filters[key];};

  form.addEventListener('change',event=>{
    const input=event.target;
    const rule=FILTER_CATALOG[input.name];
    if(!state.filtersReady||!rule||SEARCH_KIND[rule.choice])return;
    setValues(input.name,input.tagName==='SELECT'?[input.value].filter(Boolean):[...form.querySelectorAll(`input[name="${input.name}"]:checked`)].map(i=>i.value));
    changed();
  });
  root.querySelector('.cp-presets').addEventListener('click',event=>{
    const b=event.target.closest('[data-preset]');if(!state.filtersReady||!b)return;
    const preset=FILTER_PRESETS.find(p=>p.id===b.dataset.preset);
    state.filters=b.getAttribute('aria-pressed')==='true'?{}:knownFilters(preset.filters);
    syncInputs();changed();
  });
  root.querySelector('[data-clear]').addEventListener('click',()=>{state.filters={};syncInputs();changed();});
  const setBoxes=()=>[...dialog.querySelectorAll('input[name="set"]')];
  dialog.addEventListener('change',event=>{if(event.target.name==='set'){state.setIds=setBoxes().filter(b=>b.checked).map(b=>b.value);changed();}});
  // Each visit starts from the full list. Only mouse users get the search box focused, so phones don't open the keyboard over the list.
  root.querySelector('[data-open-sets]').addEventListener('click',()=>{const search=dialog.querySelector('[data-set-search]');search.value='';search.dispatchEvent(new Event('input'));dialog.showModal();if(matchMedia('(pointer:fine)').matches)search.focus();});
  for(const b of dialog.querySelectorAll('[data-close-sets]'))b.addEventListener('click',()=>dialog.close());
  // A click on the backdrop (outside the panel) closes it, like Escape.
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  root.querySelector('[data-latest-only]').addEventListener('click',()=>chooseSets([latest]));
  const chooseSets=ids=>{for(const box of setBoxes())box.checked=ids.includes(box.value);state.setIds=setBoxes().filter(b=>b.checked).map(b=>b.value);changed();};
  root.querySelector('[data-all-sets]').addEventListener('click',()=>chooseSets(sets.map(s=>s.set_id)));
  root.querySelector('[data-clear-sets]').addEventListener('click',()=>chooseSets([]));
  root.querySelector('[data-set-search]').addEventListener('input',event=>{
    const term=event.target.value.trim().toLowerCase();let shown=0;
    for(const label of dialog.querySelectorAll('[data-set-name]')){const match=!term||label.dataset.setName.includes(term);label.hidden=!match;if(match)shown++;}
    root.querySelector('[data-no-sets]').hidden=shown>0;
  });

  for(const box of root.querySelectorAll('[data-search]')) {
    const key=box.dataset.search,kind=SEARCH_KIND[FILTER_CATALOG[key].choice],input=box.querySelector('input'),results=box.querySelector('.cp-results');
    let timer=null,seq=0;
    const hide=()=>{results.hidden=true;results.innerHTML='';};
    input.addEventListener('input',()=>{
      clearTimeout(timer);const term=input.value.trim();
      if(!state.filtersReady||term.length<2||!state.setIds.length){hide();return;}
      const mine=++seq;
      timer=setTimeout(async()=>{
        try{
          const {values}=await api(`/v1/practice-filters/values?kind=${kind}&environment=mixed&setIds=${encodeURIComponent(state.setIds.join(','))}&q=${encodeURIComponent(term)}`);
          if(mine!==seq||!state.filtersReady)return;
          const chosen=new Set(state.filters[key]||[]);
          const fresh=values.filter(v=>!chosen.has(v.value));
          results.innerHTML=fresh.length?fresh.map(v=>`<li><button type="button" data-add="${esc(v.value)}">${esc(v.value)}</button></li>`).join(''):'<li class="cp-empty">No matches in these sets.</li>';
          results.hidden=false;
        }catch(e){if(mine===seq&&state.filtersReady){if(readinessError(e)){applyReadiness(false);hide();return;}results.innerHTML=`<li class="cp-empty">${esc(filterErrorMessage(e,'Couldn’t search. Try again.'))}</li>`;results.hidden=false;}}
      },250);
    });
    box.addEventListener('click',event=>{
      if(!state.filtersReady)return;
      const add=event.target.closest('[data-add]'),remove=event.target.closest('[data-remove]');
      if(add){setValues(key,[...new Set([...(state.filters[key]||[]),add.dataset.add])].slice(0,32));input.value='';hide();syncInputs();changed();input.focus();}
      if(remove){setValues(key,(state.filters[key]||[]).filter(v=>v!==remove.dataset.remove));syncInputs();changed();input.focus();}
    });
  }

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!state.setIds.length){error.textContent='Choose at least one set.';return;}
    if(!state.playable)return;
    const filters=state.filtersReady&&Object.keys(state.filters).length?state.filters:undefined;
    // "Latest set only" is saved as no sets, so it follows the next release instead of pinning today's set.
    saveCustomPractice({setIds:latestOnly()?[]:state.setIds,filters:state.filters});
    startButton.disabled=true;
    try{await start({setIds:state.setIds,filters});}
    catch(e){
      startButton.disabled=false;
      // Most start problems leave the choices usable, so keep them on screen.
      if(filters&&readinessError(e)){applyReadiness(false);error.textContent=SETS_ONLY_UPDATING;}
      else if(e?.status===409||e?.status===400||e?.status===503)error.textContent=e.message;
      else throw e;
    }
  });
  applyReadiness(state.filtersReady);poll();
}
