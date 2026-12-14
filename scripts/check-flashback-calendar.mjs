import {pathToFileURL} from 'node:url';
import calendar from '../data/flashback-calendar.json' with {type:'json'};
import {firstDay} from '../worker/flashback-preview.mjs';

const months='January February March April May June July August September October November December'.split(' ');
function date(year,month,day) {
  const value=new Date(Date.UTC(year,months.indexOf(month),Number(day)));
  if(!months.includes(month)||value.getUTCDate()!==Number(day))throw Error('Invalid calendar date');
  return value.toISOString().slice(0,10);
}
const text=html=>html.replace(/<[^>]+>/g,'').replace(/&(?:nbsp|#160);/gi,' ')
  .replace(/&(?:ndash|#8211);/gi,'–').replace(/&(?:mdash|#8212);/gi,'—')
  .replace(/&(?:reg|#174);/gi,'®').replace(/&(?:trade|#8482);/gi,'™').replace(/\s+/g,' ').trim();
const normalize=name=>name.replace(/[®™]/g,'').replace(/\s*[—|]\s*/g,' ').trim().toLowerCase();

// This specific release calendar spans fall 2026 to winter 2027.
// Never infer a year from the machine clock or infer a set from a substring.
export function parseCalendar(html) {
  const sections=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    .split(/<h[1-6]\b[^>]*>/i).filter(s=>text(s.split(/<\/h[1-6]>/i)[0])==='Flashback Premier Draft');
  if(sections.length!==1)throw Error('Expected one Flashback Premier Draft section');
  const events=[];
  for(const [,item] of sections[0].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const match=text(item).match(/^(\w+) (\d{1,2})\s*[–—-]\s*(?:(\w+) )?(\d{1,2}):\s*(.+)$/);
    if(!match)throw Error('Unrecognized Flashback entry');
    const [,month,a,other,b,name]=match;
    const year=months.indexOf(month)>=9?2026:2027;
    const start=date(year,month,a);
    const end=date(year+Number(month==='December'&&other==='January'),other||month,b);
    if(end<start)throw Error('Reversed event dates');
    if(end<firstDay)continue;
    const setId=calendar.events.find(e=>normalize(e.name)===normalize(name))?.setId;
    if(!setId)throw Error('Unreviewed Flashback format or variant');
    events.push({setId,start,end,name});
  }
  if(!events.length)throw Error('Missing January schedule');
  return events;
}

export function reconcile(html) {
  const events=parseCalendar(html);
  const keys=list=>list.map(e=>[e.setId,e.start,e.end].join('/')).sort().join(',');
  if(keys(events)!==keys(calendar.events))throw Error('Flashback dates or lineup changed. Review the official schedule.');
  return {...calendar,events,checkedAt:new Date().toISOString()};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const response=await fetch(calendar.source,{signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw Error('Calendar fetch failed');
  console.log(JSON.stringify(reconcile(await response.text()),null,2));
}
