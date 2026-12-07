// Private editorial presentation only. No player IDs, provider calls or file
// writes. Input must be the consent-filtered collectWeeklyRecap snapshot.
import {STORE_LINKS} from '../weekly-patreon-contract.mjs';

const formats=['mixed','powered-cube','latest'];
const names={mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=(v,d=1)=>{if(v===null||v===''||!Number.isFinite(Number(v)))throw Error('weekly-editorial-number');return Number(v).toFixed(d);};
const date=(v,weekday=false)=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||new Date(v+'T12:00:00Z').toISOString().slice(0,10)!==v)throw Error('weekly-editorial-date');return new Intl.DateTimeFormat('en-US',{timeZone:'UTC',...(weekday?{weekday:'long'}:{}),month:'long',day:'numeric'}).format(new Date(v+'T12:00:00Z'));};
const label=(env,set)=>{if(!names[env])throw Error('weekly-editorial-format');return names[env]+(env==='latest'&&set?' — '+set:'');};
const rankRow=(r,season=false)=>({rank:Number(r.rank),name:String(r.name),value:number(r.score),...(season?{average:number(r.average_score),days:number(r.days,0)}:{})});
const boardRows=(board,season=false)=>board.rows.filter(r=>Number(r.rank)<=5).map(r=>rankRow(r,season));
const exactBoards=boards=>formats.map(environment=>{const found=boards.filter(b=>b.environment===environment);if(found.length!==1)throw Error('weekly-editorial-board');return found[0];});

// Produces native text/heading/list blocks plus independently rendered media
// references. No giant composite and no editorial content hidden in pixels.
// The provider adapter must prove support for these blocks before live use.
export function buildWeeklyEditorial(article){
 const range=date(article.start)+' – '+date(article.end);
 const weekly=exactBoards(article.weekly), season=article.seasonBoards.length?exactBoards(article.seasonBoards):[];
 const perfect=article.perfectDailies||[], hard=article.hardest, easy=article.easiest;
 const blocks=[], media=[];
 const add=(type,text)=>blocks.push({type,text});
 const picture=(id,alt)=>{media.push({id,alt});blocks.push({type:'image',id,alt});};
 const board=(b,seasonBoard=false)=>{
  add('h3',label(b.environment,article.seasonName));
  const rows=boardRows(b,seasonBoard);
  for(const r of rows)blocks.push({type:'rank',...r});
  picture((seasonBoard?'season-':'week-')+b.environment,label(b.environment,article.seasonName)+(seasonBoard?' season leaderboard':' weekly leaderboard'));
 };
 const highlights=[];
 const byPlayer=new Map();
 for(const p of perfect){
  if(p.name==='Anonymous player')continue;
  const key=JSON.stringify([p.day,p.name]);
  const row=byPlayer.get(key)||{day:p.day,name:p.name,formats:new Set()};
  row.formats.add(p.environment);byPlayer.set(key,row);
 }
 const triples=[...byPlayer.values()].filter(x=>formats.every(f=>x.formats.has(f)));
 for(const t of triples)highlights.push(t.name+' scored 100 in all three Daily formats on '+date(t.day)+'.');
 if(easy&&Number(easy.matches)===Number(easy.total)&&Number(easy.total)>0)highlights.push('Every one of the '+number(easy.total,0)+' players answering this week’s easiest pick matched the trophy drafter.');
 add('p',highlights.length?highlights.join(' '):'Here are last week’s winners and highlights from Pack One.');
 add('h2',"Last Week's Weekly Winners");
 weekly.forEach(b=>board(b));
 add('p','Weekly standings use your best three Daily scores, divided by three. Ties through fifth place are included.');
 if(perfect.length){
  add('h2','Perfect Dailies');
  add('p',perfect.length+' perfect '+(perfect.length===1?'score':'scores')+' this week.');
  const groups=new Map();
  for(const p of perfect){const key=JSON.stringify([p.day,p.environment]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p.name);}
  for(const [key,players] of groups){const [day,env]=JSON.parse(key);add('p',date(day)+' · '+label(env)+': '+players.join(', ')+' — 100');}
  picture('perfect-dailies','Perfect Daily scores');
 }
 if(hard&&hard.rows?.length){
  add('h2','Hardest Daily');
  add('h3',date(hard.day,true)+' — '+label(hard.environment));
  add('p','The Daily averaged '+number(hard.mean)+', compared with '+number(hard.rest)+' across the other six days of the week.');
  for(const r of boardRows(hard))blocks.push({type:'rank',...r});
  picture('hardest-daily','Hardest Daily leaderboard');
 }
 if(easy){
  add('h2','Easiest Pick');
  add('h3',number(easy.match_pct,Number.isInteger(Number(easy.match_pct))?0:1)+'% of you got this one right!');
  add('p',date(easy.day,true)+' · '+label(easy.environment,easy.environment==='latest'?article.seasonName:null)+' · P1P'+number(easy.pick_number,0));
  if(easy.prior_picks?.length)add('p','Prior picks: '+easy.prior_picks.map(c=>c.name).join(', ')+'.');
  add('p',number(easy.matches,0)+' of '+number(easy.total,0)+' players chose '+easy.trophy_name+', matching the original trophy drafter.');
  picture('easiest-pick','Historical pick with prior picks and highlighted trophy choice');
 }
 if(season.length){add('h2','Season Watch');season.forEach(b=>board(b,true));}
 add('h2','Play Pack One');
 for(const [text,href] of [['packone.pro',STORE_LINKS.web],['Download on the App Store',STORE_LINKS.ios],['Get it on Google Play',STORE_LINKS.android]])blocks.push({type:'link',text,href});
 picture('weekly-footer','Play Pack One and official store badges');
 return {title:'Pack One Weekly | '+range,blocks,media};
}

export function weeklyEditorialHtml(editorial){
 return editorial.blocks.map(b=>{
  if(b.type==='image')return ''; // Media are separate, private attachments.
  if(b.type==='rank'){
   const line=esc(b.rank)+'. '+esc(b.name)+' — '+esc(b.value)+(b.average===undefined?'':' rating · '+esc(b.average)+' average · '+esc(b.days)+' days');
   return '<p>'+(b.rank===1?'<strong>'+line+'</strong>':line)+'</p>';
  }
  if(b.type==='link'){
   if(!Object.values(STORE_LINKS).includes(b.href))throw Error('weekly-editorial-link');
   return '<p><a href="'+esc(b.href)+'">'+esc(b.text)+'</a></p>';
  }
  if(!['p','h2','h3'].includes(b.type))throw Error('weekly-editorial-block');
  return '<'+b.type+'>'+esc(b.text)+'</'+b.type+'>';
 }).join('');
}
