// Pure server-side preparation; imports no Playwright or filesystem code.
import {buildWeeklyEditorial,buildSeasonResultsEditorial} from './pack-one-weekly-editorial.mjs';
import {buildNativeGuidePresentation,buildNativePickEditorial} from '../patreon-native-additional-contract.mjs';
import {weeklyHtml} from './pack-one-weekly-presentation.mjs';
import {seasonEditorialHtml} from './pack-one-season-presentation.mjs';
import {guidePanelDocument} from './pack-one-guide-presentation.mjs';
import {nativeHash} from '../weekly-native-contract.mjs';
import {PRESENTATION_VERSION,BRAND_MARKERS,validatePresentation,presentationTextManifest} from '../patreon-presentation-contract.mjs';
export function buildRemotePresentation(kind,article,{revision=process.env.PACK1_RELEASE_COMMIT||'unbundled'}={}){
 let editorial,document=null;
 if(kind==='weekly'){editorial=buildWeeklyEditorial(article);document=weeklyHtml(article,BRAND_MARKERS);}
 else if(kind==='season-results'){editorial=buildSeasonResultsEditorial(article);document=seasonEditorialHtml(article,BRAND_MARKERS);}
 else if(kind==='midseason-guide'){const guide=buildNativeGuidePresentation(article);editorial=guide.editorial;document=guidePanelDocument(guide.panels,BRAND_MARKERS);}
 else if(kind==='pick-of-week')editorial=buildNativePickEditorial(article);
 else throw Error('presentation-kind');
 const payload={version:PRESENTATION_VERSION,revision,kind,editorial,document};
 return validatePresentation({...payload,sha256:nativeHash(payload)},{kind,article,title:editorial.title,bodySha:nativeHash(presentationTextManifest(kind,editorial,article))});
}
