import {pathToFileURL} from 'node:url';
import {productionAccount,queryEvents} from './launch-alert.mjs';
import {gatewayLatency} from './gateway-latency.mjs';
import {WINDOW_MS} from '../launch-monitoring.mjs';

export async function readLatency({env=process.env,fetcher=fetch,now=Date.now(),hours=1}={}){
  if(env.CI||env.GITHUB_ACTIONS||!env.CLOUDFLARE_EDGE_TOKEN)throw Error('Use a private operator session.');
  if(!Number.isInteger(hours)||hours<1||hours>24)throw Error('Choose 1 through 24 hours.');
  const account=await productionAccount(fetcher,env);
  const events=[];
  for(let start=now-hours*3600000;start<now;start+=WINDOW_MS){
    events.push(...await queryEvents(fetcher,env.CLOUDFLARE_EDGE_TOKEN,account,start,Math.min(start+WINDOW_MS,now)));
  }
  return gatewayLatency(events);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  readLatency({hours:Number(process.argv[2]??1)}).then(result=>console.log(JSON.stringify(result)))
    .catch(()=>{console.error('Private gateway latency unavailable. Check operator access, time range and telemetry coverage.');process.exitCode=1;});
}
