# Isolated sponsor review: one Bluesky masthead, one opening Short splash,
# no persistent sponsor on gameplay frames, and a lower closing sponsor card.
from pathlib import Path
from base64 import b64encode
p=Path('scripts/render-social-motion-review.mjs')
s=p.read_text()
banner='data:image/png;base64,'+b64encode(Path('assets/sponsors/fixture-desktop.png').read_bytes()).decode()
mobile='data:image/png;base64,'+b64encode(Path('assets/sponsors/fixture-mobile.png').read_bytes()).decode()
masthead='<aside class="sponsor-masthead" aria-label="Paid presenting sponsor"><div class="sponsor-label">PRESENTED BY</div><img src="'+banner+'" alt="Your Brand"></aside>'
end='<div class="sponsor-end"><div class="sponsor-label">PRESENTED BY</div><img src="'+mobile+'" alt="Your Brand sponsor message"></div>'
splash='<div class="sponsor-splash"><div class="splash-kicker">PACK ONE DAILY PICK</div><div class="sponsor-label">PRESENTED BY</div><img src="'+mobile+'" alt="Your Brand sponsor message"></div>'
css="""
main.post{padding:32px 42px 30px;gap:9px}
main.post:before{display:none}
.sponsor-masthead{flex:none;background:#0a1d47;padding:11px 13px 13px;border-radius:14px;display:flex;flex-direction:column;align-items:center;gap:5px}
.sponsor-label{color:#fff;font:700 27px/1.05 Source,Arial,sans-serif;letter-spacing:2.5px;text-align:center}
.sponsor-masthead img{display:block;width:100%;max-height:244px;object-fit:contain;flex:none}
main.post header{padding:0 0 5px;min-height:36px}
main.post .brand{font-size:32px;gap:8px}main.post .brand img{width:36px;height:36px}
main.post header>span{font-size:25px}
main.post .topline{height:5px}
main.post section{gap:10px}
main.post .eyebrow{font-size:25px}
main.post .prior-card{padding:5px}main.post .prior-card img{width:46px}main.post .prior-card small{margin-top:1px;font-size:17px}
main.post .option-label{margin-top:7px}
main.post footer{font-size:28px;min-height:36px;padding-top:6px}
main.post[data-density="2"] .prior-grid.compact{grid-template-columns:repeat(4,minmax(0,1fr))}
main.post[data-density="2"] .prior-card{font-size:20px}
main.post[data-density="2"] .choice>img{border-width:3px}
main:has(.sponsor-splash){background:#0a1d47;color:#fff}
main:has(.sponsor-splash):before{display:none}
main:has(.sponsor-splash) header,main:has(.sponsor-splash) .topline{display:none}
main:has(.sponsor-splash) footer{visibility:hidden}
main:has(.sponsor-splash) section{justify-content:center}
.sponsor-splash{display:flex;flex-direction:column;align-items:center;gap:40px;width:100%;text-align:center}
.splash-kicker{font:700 35px/1.1 Source,Arial,sans-serif;letter-spacing:3px;color:#b9dcff}
.sponsor-splash .sponsor-label{font-size:34px}
.sponsor-splash img{display:block;width:100%;height:auto;object-fit:contain;border-radius:16px}
main:has(.sponsor-end) .end{gap:22px}
main:has(.sponsor-end) .end>img{width:70px;height:70px}
main:has(.sponsor-end) .end h1{font-size:75px}
main:has(.sponsor-end) .end p{font-size:36px}
main:has(.sponsor-end) .end strong{font-size:62px}
.sponsor-end{display:flex;flex-direction:column;align-items:center;gap:12px;width:100%;padding:16px;border-radius:14px;background:#0a1d47;margin-top:20px}
.sponsor-end img{display:block;width:100%;height:auto;max-height:300px;object-fit:contain;border-radius:7px}
"""
anchor="\n`;"
assert s.count(anchor)==1
s=s.replace(anchor,"\n"+css+anchor,1)
a=s.index("  await load(motionGraphic(f,plan,logo),true,'bluesky');")
b=s.index(" }finally{await tab.close()",a)
capture="""  await load(__MASTHEAD__+motionGraphic(f,plan,logo),true,'bluesky');
  await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
  await tab.screenshot({path:'artifacts/visual-preview/bluesky-sponsor.png',animations:'disabled'});
  const opening=shots[0].body.replace(/<section>[\s\S]*?<\/section>/,'<section>'+__SPLASH__+'</section>');
  await load(opening,false,'sponsor-splash');
  await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
  await tab.screenshot({path:'artifacts/visual-preview/youtube-opening-splash.png',animations:'disabled'});
  for(const [index, shot] of shots.entries()){
   const body=shot.kind==='cta'?shot.body.replace('</footer>',__END__+'</footer>'):shot.body;
   await load(body,false,shot.kind+'-'+index);
   await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
   if(shot.kind!=='cta'&&await tab.locator('.sponsor-masthead,.sponsor-end,.sponsor-splash').count())throw Error('Unexpected sponsor on content frame');
   if(shot.kind==='hook')await tab.screenshot({path:'artifacts/visual-preview/youtube-draft-content.png',animations:'disabled'});
   if(shot.kind==='cta'){
    const end=await tab.locator('.sponsor-end').boundingBox(),content=await tab.locator('section').boundingBox();
    if(!end||!content||end.y<content.y+content.height-1||end.y+end.height>1920-340)throw Error('Closing sponsor outside lower safe area');
    await tab.screenshot({path:'artifacts/visual-preview/youtube-closing-sponsor.png',animations:'disabled'});
   }
  }
  return {day:f.day,preview_only:true,layouts};
"""
import json
capture=capture.replace('__MASTHEAD__',json.dumps(masthead)).replace('__SPLASH__',json.dumps(splash)).replace('__END__',json.dumps(end))
s=s[:a]+capture+s[b:]
p.write_text(s)
