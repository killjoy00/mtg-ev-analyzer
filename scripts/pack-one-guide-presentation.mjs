// Pure guide panel document, shared by the backend and historical renderer.
import {STORE_LINKS} from '../weekly-patreon-contract.mjs';
import {seasonEditorialStyles} from '../admin/patreon-season-review.mjs';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function guidePanelDocument(panels,brand){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><style>'+brand.css+'\n'+seasonEditorialStyles+'</style></head><body><main class="weekly-article season-editorial">'+
  panels.map(x=>'<div id="'+esc(x.id)+'">'+x.html+'</div>').join('')+
  '<footer class="weekly-footer" id="weekly-footer"><a class="weekly-web" href="'+STORE_LINKS.web+'">Play Pack One · packone.pro</a><div class="weekly-badges"><a class="ios" href="'+STORE_LINKS.ios+'"><img src="'+esc(brand.ios)+'" alt="Download on the App Store"></a><a class="android" href="'+STORE_LINKS.android+'"><img src="'+esc(brand.android)+'" alt="Get it on Google Play"></a></div></footer></main></body></html>';
}
