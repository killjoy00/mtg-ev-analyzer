// Persistent, reviewed sponsorship release state. No target, secret, or command
// may be supplied through this file. Client readiness is distinct from delivery.
import fs from 'node:fs';
import path from 'node:path';

export function sponsorshipReleaseSettings(value, {webReady, nativeReady} = {}) {
  if (typeof webReady !== 'boolean' || typeof nativeReady !== 'boolean' ||
      !value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid sponsorship release settings.');
  const keys=Object.keys(value).sort().join(',');
  if (value.mode === 'off' && keys === 'mode')
    return {delivery:'0',webReady:webReady?'1':'0'};
  if(value.mode==='web-only'){
    if(!webReady||keys!=='mode,owner_approval,web_release'||
       !['owner_approval','web_release'].every(k=>typeof value[k]==='string'&&value[k].trim()&&value[k].length<=300&&!/[\r\n]/.test(value[k])))
      throw Error('Web delivery requires owner approval and a verified web release.');
    return {delivery:'web-only',webReady:'1'};
  }
  if (value.mode !== 'all-platforms' ||
      keys !== 'android_release,ios_release,mode,owner_approval,web_release' ||
      !['owner_approval','web_release','ios_release','android_release'].every(k=>
        typeof value[k] === 'string' && value[k].trim().length > 0 && value[k].length <= 300 && !/[\r\n]/.test(value[k])) ||
      !webReady || !nativeReady)
    throw Error('Live sponsorships require explicit owner approval, all three reviewed releases and both client readiness switches.');
  return {delivery:'1',webReady:'1'};
}

export function readSponsorshipRelease(root='.') {
  const read=file=>fs.readFileSync(path.join(root,file),'utf8');
  const web=/^globalThis\.PACKONE_SPONSORSHIPS=Object\.freeze\(\{enabled:(true|false)\}\);\s*$/.exec(read('sponsorship-config.js'));
  const native=/^const productionSponsorshipsReviewed = (true|false);$/m.exec(read('mobile/src/config.ts'));
  if (!web || !native) throw Error('Unable to verify reviewed sponsorship client settings.');
  return sponsorshipReleaseSettings(JSON.parse(read('.github/sponsorship-delivery.json')), {
    webReady:web[1]==='true',nativeReady:native[1]==='true',
  });
}

// Reject contradictory expectations instead of silently accepting a release.
export function expectedSponsorshipMode(args) {
  const values=args.filter(x=>x.startsWith('--expect-sponsorship-delivery='));
  if(args.includes('--expect-dormant-sponsorships'))values.push('--expect-sponsorship-delivery=0');
  if(!values.length)return null;
  if(values.length!==1||!/^--expect-sponsorship-delivery=(?:[01]|web-only)$/.test(values[0]))
    throw Error('Invalid sponsorship delivery expectation.');
  return values[0].endsWith('=1')?'all-platforms':values[0].endsWith('=web-only')?'web-only':'off';
}
export function expectedSponsorshipDelivery(args){
  const mode=expectedSponsorshipMode(args);
  return mode===null?null:mode!=='off';
}
export function expectedSponsorshipWebReady(args) {
  const values=args.filter(x=>x.startsWith('--expect-sponsorship-web-ready='));
  if(args.includes('--expect-dormant-sponsorships'))values.push('--expect-sponsorship-web-ready=0');
  if(values.length!==1||!/^--expect-sponsorship-web-ready=[01]$/.test(values[0]))
    throw Error('Invalid sponsorship web readiness expectation.');
  return values[0].endsWith('=1');
}
