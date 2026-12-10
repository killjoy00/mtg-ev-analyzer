// Rasterize the pure season presentation using the private browser.
import {captureWeeklyRecap} from './pack-one-weekly-render.mjs';
import {buildSeasonResultsEditorial,weeklyEditorialHtml} from './pack-one-weekly-editorial.mjs';
import {seasonEditorialHtml} from './pack-one-season-presentation.mjs';
export {seasonResultsMarkup,midseasonGuideMarkup,seasonEditorialHtml} from './pack-one-season-presentation.mjs';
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
