# Review-only: insert the approved generic creative into the actual social
# renderer, leaving the production templates and publishing jobs untouched.
from pathlib import Path
from base64 import b64encode
p=Path('scripts/render-social-motion-review.mjs')
s=p.read_text()
banner='data:image/png;base64,'+b64encode(Path('assets/sponsors/fixture-desktop.png').read_bytes()).decode()
mobile='data:image/png;base64,'+b64encode(Path('assets/sponsors/fixture-mobile.png').read_bytes()).decode()
anchor="=>'<header>'+brand(logo)"
assert s.count(anchor)==1
masthead='<aside class="sponsor-masthead" aria-label="Paid presenting sponsor"><div class="sponsor-label">PRESENTED BY</div><img src="'+banner+'" alt="Your Brand — Your tagline or message here."></aside>'
s=s.replace(anchor,"=>'"+masthead+"<header>'+brand(logo)",1)
# Add the larger vertical-friendly creative to the end card, not a second
# redundant copy of the persistent banner on that scene.
anchor='<div class="end"><img src="'
assert s.count(anchor)==1
s=s.replace(anchor,'<div class="end"><div class="sponsor-end"><img src="'+mobile+'" alt="Your Brand sponsor message"></div><img src="',1)
css="""
main{padding-top:106px;gap:10px}
main.post{padding:32px 42px 30px;gap:9px}
main:before{display:none}
.sponsor-masthead{flex:none;background:#0a1d47;padding:11px 13px 13px;border-radius:14px;display:flex;flex-direction:column;align-items:center;gap:5px}
.sponsor-label{color:#fff;font:700 27px/1.05 Source,Arial,sans-serif;letter-spacing:2.5px;text-align:center}
.sponsor-masthead img{display:block;width:100%;max-height:206px;object-fit:contain;flex:none}
main.post .sponsor-masthead img{max-height:244px}
header{padding:0 0 5px;min-height:36px}
.brand{font-size:32px;gap:8px}.brand img{width:36px;height:36px}
header>span{font-size:25px}
.topline{height:5px}
section{gap:10px}
main.post section{gap:10px}
.eyebrow{font-size:25px}
.prior-card{padding:5px}.prior-card img{width:46px}.prior-card small{margin-top:1px;font-size:17px}
.option-label{margin-top:7px}
footer{font-size:26px;min-height:36px;padding-top:6px}
main.post footer{font-size:28px}
main[data-density="2"] .prior-grid.compact{grid-template-columns:repeat(4,minmax(0,1fr))}
main[data-density="2"] .prior-card{font-size:20px}
main[data-density="2"] .choice>img{border-width:3px}
main[data-density="2"] .countdown strong{font-size:48px}
main[data-density="2"] .pick-prompt{font-size:44px}
main[data-density="2"] .result-name{margin-bottom:9px}
main:has(.sponsor-end) .sponsor-masthead img{display:none}
.sponsor-end{width:100%;padding:12px;border-radius:14px;background:#0a1d47}
.sponsor-end img{display:block;width:100%;height:auto;max-height:365px;object-fit:contain;border-radius:7px}
.end{gap:22px}.end>img{width:70px;height:70px}.end h1{font-size:75px}.end p{font-size:36px}.end strong{font-size:62px}
"""
anchor="\n`;"
assert s.count(anchor)==1
s=s.replace(anchor,"\n"+css+anchor,1)
# Keep the normal renderer's safe-area and text-overflow checks, and additionally
# check that the sponsor masthead is at the top and fully inside the safe area.
anchor="   const foot=document.querySelector('footer').getBoundingClientRect();"
assert s.count(anchor)==1
s=s.replace(anchor,"""   const mast=document.querySelector('.sponsor-masthead').getBoundingClientRect();
   const secTop=document.querySelector('section').getBoundingClientRect().top;
   if(mast.top<0||mast.left<0||mast.right>innerWidth||mast.bottom>=secTop)return 'sponsor masthead outside safe area';
"""+anchor,1)
a=s.index("  await load(motionGraphic(f,plan,logo),true,'bluesky');")
b=s.index(" }finally{await tab.close()",a)
s=s[:a]+"""  await load(motionGraphic(f,plan,logo),true,'bluesky');
  await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
  await tab.screenshot({path:'artifacts/visual-preview/bluesky-sponsor-v2.png',animations:'disabled'});
  for(const [index, shot] of shots.entries()){
   await load(shot.body,false,shot.kind+'-'+index);
   await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
   if(['hook','results','cta'].includes(shot.kind))
    await tab.screenshot({path:'artifacts/visual-preview/youtube-sponsor-'+shot.kind+'-v2.png',animations:'disabled'});
  }
  return {day:f.day,preview_only:true,layouts};
"""+s[b:]
p.write_text(s)
