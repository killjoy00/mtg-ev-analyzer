// Private publication presentation only. The content/receipts are unchanged.
import {midseasonGuideContent,seasonEditorialStyles} from '../admin/patreon-season-review.mjs';
import {FORMATS} from './pack-one-weekly-data.mjs';
import {captureWeeklyRecap,STORE_LINKS} from './pack-one-weekly-render.mjs';
import {buildSeasonResultsEditorial,weeklyEditorialHtml,SEASON_THANK_YOU} from './pack-one-weekly-editorial.mjs';
import {LATEST_DAILY_LINK} from '../weekly-native-contract.mjs';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'};
const count=v=>{if(!Number.isSafeInteger(v)||v<0)throw Error('season-invalid-count');return v.toLocaleString('en-US');};
const n=v=>{if(v===null||!Number.isFinite(Number(v)))throw Error('season-invalid-score');return Number(v).toFixed(1);};
const date=v=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}).format(new Date(v+'T12:00:00Z'));
const names=rows=>rows.map(r=>esc(r.name)).join(', ');
const columns=widths=>'<colgroup>'+widths.map(w=>'<col style="width:'+w+'%">').join('')+'</colgroup>';
const table=(headers,rows,{widths=[],className=''}={})=>'<table class="edition-table '+className+'">'+(widths.length?columns(widths):'')+'<thead><tr>'+headers.map((h,i)=>'<th scope="col"'+(className==='edition-standing'&&i===1?' class="edition-name"':'')+'>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table>';
const frame=(a,brand,series,title,content)=>'<main class="weekly-article season-editorial"><header class="weekly-header"><img src="'+esc(brand.logo)+'" alt="Pack One"><span class="edition-wordmark">Pack One<small>Daily draft challenge</small></span></header><p class="edition-eyebrow">'+esc(series)+(a.kind==='midseason-guide'?' · '+esc(a.seasonName):'')+'</p><h1>'+esc(title)+'</h1><p class="weekly-date">'+esc(date(a.start))+' – '+esc(date(a.end))+'</p>'+content+
 '<footer class="weekly-footer" id="weekly-footer"><a class="weekly-web" href="'+STORE_LINKS.web+'">Play Pack One · packone.pro</a><div class="weekly-badges"><a class="ios" href="'+STORE_LINKS.ios+'"><img src="'+esc(brand.ios)+'" alt="Download on the App Store"></a><a class="android" href="'+STORE_LINKS.android+'"><img src="'+esc(brand.android)+'" alt="Get it on Google Play"></a></div></footer></main>';
function standing(board){
 const rows=board.rows.filter(r=>r.rank>=1&&r.rank<=5);
 return '<section class="run-board" id="season-'+esc(board.environment)+'"><h3>'+esc(labels[board.environment])+'</h3>'+(rows.length?table(['Rank','Player','Days','Avg.','Rating'],rows.map(r=>'<tr'+(r.rank===1?' class="weekly-winner"':'')+'><td>'+count(r.rank)+'</td><td class="edition-name">'+esc(r.name)+'</td><td>'+count(r.days)+'</td><td>'+n(r.average_score)+'</td><td>'+n(r.score)+'</td></tr>').join(''),{widths:[11,43,14,15,17],className:'edition-standing'}):'<p class="weekly-note">No eligible standings.</p>')+'</section>';
}
export function seasonResultsMarkup(a,brand){
 // Use the approved native editorial for review prose too. The screenshot
 // targets contain only the category and table, never the race paragraph.
 const editorial=buildSeasonResultsEditorial(a);
 const renderBlock=b=>weeklyEditorialHtml({title:editorial.title,blocks:[b]});
 const body=editorial.blocks.slice(2);
 const footerIndex=body.findIndex(b=>b.type==='h2'&&b.text==='Play Pack One');
 const content=(footerIndex<0?body:body.slice(0,footerIndex)).map((b,i,all)=>{
  if(b.type==='image'){
   const board=a.seasonBoards.find(x=>'season-'+x.environment===b.id);
   if(!board)throw Error('season-missing-board');
   return standing(board);
  }
  if(b.type==='h3'&&Object.values(labels).includes(b.text))return '';
  if(b.type==='h2'&&b.text.endsWith(' is live! Start playing the new season today.')){
   const next=all[i+1];if(next?.href!==LATEST_DAILY_LINK)throw Error('season-next-link');
   return '<section class="edition-next-set">'+renderBlock(b)+renderBlock(next)+'</section>';
  }
  if(b.type==='link'&&b.href===LATEST_DAILY_LINK)return '';
  return renderBlock(b);
 }).join('');
 return frame(a,brand,'Season Results & Awards',"That's a wrap, "+a.seasonName+'.',content);
}
export function midseasonGuideMarkup(a,brand){
 if(!a.decisions?.insight)throw Error('guide-invalid-article');
 return frame(a,brand,'Midseason Set Guide',a.decisions.insight.title,midseasonGuideContent(a));
}
export function seasonEditorialHtml(a,brand){
 // Bundled brand fonts/assets remain exactly those of the existing weekly
 // publisher. Use edition-only overrides rather than changing weekly/Lab.
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+brand.css+'\nhtml,body{margin:0!important;padding:0!important;background:#f7f8fa!important;color:#101820!important}'+seasonEditorialStyles+'</style></head><body>'+(a.kind==='season-results'?seasonResultsMarkup(a,brand):midseasonGuideMarkup(a,brand))+'</body></html>';
}
export function captureSeasonEditorial(a,options={}){
 return captureWeeklyRecap(a,{...options,renderHtml:seasonEditorialHtml});
}

export async function captureNativeSeasonResults(a,options={}){
 const editorial=buildSeasonResultsEditorial(a);
 const {panels}=await captureWeeklyRecap(a,{...options,jpeg:false,panelsOnly:true,renderHtml:seasonEditorialHtml});
 const media=editorial.media.map(slot=>{
  const png=panels[slot.id];
  if(!Buffer.isBuffer(png)||png.length<100||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('season-native-media-missing');
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
  if(width<100||height<100||width>2000||height>5000)throw Error('season-native-media-dimensions');
  return {...slot,png,width,height};
 });
 return {...editorial,html:weeklyEditorialHtml(editorial),media};
}
