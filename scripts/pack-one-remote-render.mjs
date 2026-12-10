// Private desktop renderer for server-defined static layouts. No remote
// code, no downloaded libraries, no persistent article/graphic cache.
import {captureWeeklyRecap} from './pack-one-weekly-render.mjs';
import {captureNativePick} from './pack-one-native-additional-render.mjs';
import {validatePresentation} from '../patreon-presentation-contract.mjs';
const pngHeader=Buffer.from([137,80,78,71,13,10,26,10]);
export async function captureRemotePresentation(prepared,{kind,chromiumImpl,brand,loadCover}={}){
 const plan=validatePresentation(prepared.presentation,{kind,article:prepared.article,title:prepared.title,bodySha:prepared.body_sha256});
 const editorial=plan.editorial;
 if(kind==='pick-of-week'){
  if(typeof loadCover!=='function')throw Error('presentation-cover');
  return captureNativePick(prepared.article,await loadCover(prepared.article),{chromiumImpl,editorial});
 }
 const {panels}=await captureWeeklyRecap(null,{chromiumImpl,brand,panelsOnly:true,staticPlan:true,panelIds:editorial.media.map(x=>x.id),renderHtml:()=>plan.document});
 const media=editorial.media.map(slot=>{
  const png=panels[slot.id];
  if(!Buffer.isBuffer(png)||png.length<100||!png.subarray(0,8).equals(pngHeader))throw Error('presentation-media');
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
  if(width<100||height<100||width>2000||height>5000)throw Error('presentation-media-size');
  return {...slot,png,width,height};
 });
 return {...editorial,media};
}
