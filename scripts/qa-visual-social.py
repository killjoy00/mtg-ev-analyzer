from pathlib import Path
p=Path('scripts/render-social-motion-review.mjs')
s=p.read_text()
anchor="+'</footer>'"
# Add preview-only attribution to the real renderer's stage footer.
assert anchor in s
s=s.replace(anchor,"+'<span style=\"display:block;font-size:26px;margin-top:8px;color:#526c80\">Presented by Fixture Guild</span></footer>'",1)
a=s.index("  await load(motionGraphic(f,plan,logo),true,'bluesky');")
b=s.index(" }finally{await tab.close()",a)
s=s[:a]+"""  await load(motionGraphic(f,plan,logo),true,'bluesky');
  await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
  await tab.screenshot({path:'artifacts/visual-preview/bluesky-daily-pick.png',animations:'disabled'});
  await load(shots[0].body,false,'short-opening');
  await tab.evaluate(()=>document.querySelector('main').style.setProperty('--entry','1'));
  await tab.screenshot({path:'artifacts/visual-preview/youtube-short-opening.png',animations:'disabled'});
  return {day:f.day,preview_only:true,layouts};
"""+s[b:]
p.write_text(s)
