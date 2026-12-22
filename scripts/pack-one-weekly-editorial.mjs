// Private editorial presentation only. No player IDs, provider calls or file
// writes. Input must be the consent-filtered collectWeeklyRecap snapshot.
import {STORE_LINKS,seasonTitle} from '../weekly-patreon-contract.mjs';
import {LATEST_DAILY_LINK} from '../weekly-native-contract.mjs';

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
 const range=date(article.start)+' – '+date(article.end)+', '+article.end.slice(0,4);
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
 for(const event of article.flashbacks||[]){
  add('h2','Flashback Draft: '+event.set);
  const winners=new Intl.ListFormat('en-US').format(event.names);
  add('p',winners+(event.names.length===1?' won':' tied for first')+' with a score of '+number(event.score)+'.');
 }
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
  add('p',date(easy.day,true)+' · '+label(easy.environment)+' · P1P'+number(easy.pick_number,0));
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
   if(!Object.values(STORE_LINKS).includes(b.href)&&!(editorial.title.startsWith('Pack One Season Results & Awards | ')&&b.href===LATEST_DAILY_LINK))throw Error('weekly-editorial-link');
   return '<p><a href="'+esc(b.href)+'">'+esc(b.text)+'</a></p>';
  }
  if(!['p','h2','h3'].includes(b.type))throw Error('weekly-editorial-block');
  return '<'+b.type+'>'+(b.type==='p'&&b.bold===true?'<strong>'+esc(b.text)+'</strong>':esc(b.text))+'</'+b.type+'>';
 }).join('');
}

/** The approved season finale, as native article text and four independent
 * branded graphics. Same consent-filtered snapshot and deterministic awards.
 * Keep every tied placement, never derive new award claims in the renderer. */
export const SEASON_THANK_YOU="Thank you to everyone who played Pack One this season, whether you played one Daily or came back every day. Many of the improvements this season came from your feedback, and I appreciate you taking the time to play and share your thoughts.";
const seasonCount=v=>{if(!Number.isSafeInteger(v)||v<0)throw Error('season-invalid-count');return v.toLocaleString('en-US');};
const joinNames=items=>items.length<2?items[0]||'':items.length===2?items.join(' and '):items.slice(0,-1).join(', ')+', and '+items.at(-1);
const ordinal=n=>({1:'first',2:'second',3:'third',4:'fourth',5:'fifth'})[n]||String(n);
function seasonParticipationLines(p){
 if(!p)throw Error('season-participation-missing');
 const c=seasonCount;
 return [c(p.players)+' distinct users',c(p.completed)+' completed Dailies',c(p.picks)+' picks made',c(p.matches)+' trophy picks matched',...(p.average===null?[]:[number(p.average)+' average score']),c(p.perfect)+' perfect Dailies'];
}
function seasonRaceSummary(races){
 const opener='Congratulations to our season champions!';
 return races.length===3&&races.every(r=>Number.isFinite(r.margin)&&r.margin<1)?opener+' All three races were decided by less than one rating point.':opener;
}
function seasonRaceText(r,races=[]){
 if(!r)return '';
 const winners=joinNames(r.winners);
 if(r.winners.length>1)return winners+' share first place on season rating.';
 const runners=joinNames(r.runnersUp||[]);
 const closest=r.margin!==null&&r.margin>0&&races.length===3&&races.every(x=>x===r||x.margin!==null&&x.margin>r.margin);
 const lead=winners+' finished first with an average score of '+number(r.average);
 if(r.margin===null)return lead+'.';
 const margin=r.margin<.1?'less than 0.1':number(r.margin);
 const behind=runners?' ahead of '+runners:'';
 return lead+'. '+(closest?'This was the closest race of the season, with a margin of ':'The winning margin was ')+margin+' rating points'+behind+'.';
}
function seasonAllRoundText(row,only){
 return row.name+(only?' was the only player to finish in the top five across all three season leaderboards: ':' finished in the top five across all three season leaderboards: ')+joinNames(formats.map(env=>ordinal(row.ranks.find(r=>r.environment===env).rank)+' in '+names[env]))+'.';
}
export function buildSeasonResultsEditorial(a){
 if(a?.kind!=='season-results'||!Array.isArray(a.seasonBoards)||!Array.isArray(a.perfectAwards))throw Error('season-invalid-article');
 const title=seasonTitle(a.kind,a.seasonName),blocks=[],media=[],races=a.races||[];
 const add=(type,text,bold=false)=>blocks.push({type,text,...(bold?{bold:true}:{})});
 const picture=(id,alt)=>{media.push({id,alt});blocks.push({type:'image',id,alt});};
 add('h2',"That's a wrap, "+a.seasonName+'.');
 add('p',date(a.start)+' - '+date(a.end)+', '+a.end.slice(0,4)+'.');
 add('p',SEASON_THANK_YOU);
 add('h2',a.seasonName+' Season by the numbers');
 for(const line of seasonParticipationLines(a.wrap?.participation))add('p',line,true);
 add('h2','Final '+a.seasonName+' Season Standings');
 add('p',seasonRaceSummary(races));
 for(const b of exactBoards(a.seasonBoards)){
  add('h3',names[b.environment]);
  const text=seasonRaceText(races.find(r=>r.environment===b.environment),races);
  if(text)add('p',text);
  if(!b.rows.length)add('p','No eligible standings.');
  picture('season-'+b.environment,names[b.environment]+' final season leaderboard');
 }
 const perfect=a.perfectAwards,attend=(a.wrap?.attendance||[]).filter(r=>r.everyDaily),all=a.allRounders||[];
 if(perfect.length||attend.length||all.length)add('h2','Season Awards');
 if(perfect.length){
  add('h3','Most Perfect Dailies');
  for(const env of formats){
   const rows=perfect.filter(r=>r.environment===env);
   if(rows.length)add('p',names[env]+': '+joinNames(rows.map(r=>r.name))+' — '+seasonCount(rows[0].days));
  }
 }
 if(attend.length){
  add('h3','Perfect Attendance');
  add('p',joinNames(attend.map(r=>r.name))+' completed all '+seasonCount(a.wrap.scheduled)+' Dailies across the three formats.');
 }
 if(all.length){
  add('h3','Top Five in All Three');
  for(const row of all)add('p',seasonAllRoundText(row,all.length===1));
 }
 const next=a.nextSetName;
 if(typeof next==='string'&&next.trim()===next&&next.length>0&&next.length<=120&&!/[\r\n]/.test(next)){
  add('h2',next+' is live! Start playing the new season today.');
  blocks.push({type:'link',text:"Play today's "+next+' Daily.',href:LATEST_DAILY_LINK});
 }else add('p','Thanks for playing!');
 add('h2','Play Pack One');
 for(const [text,href] of [['packone.pro',STORE_LINKS.web],['Download on the App Store',STORE_LINKS.ios],['Get it on Google Play',STORE_LINKS.android]])blocks.push({type:'link',text,href});
 picture('weekly-footer','Play Pack One and official store badges');
 return {title,blocks,media};
}
