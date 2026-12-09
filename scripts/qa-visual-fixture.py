# Offline synthetic visual-review assets and preview-only source modifications.
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
root = Path.cwd()
out = root / 'assets/sponsors'
out.mkdir(parents=True, exist_ok=True)
fonts = ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf']
def font(n):
    for f in fonts:
        if Path(f).exists(): return ImageFont.truetype(f,n)
    return ImageFont.load_default(size=n)
def art(w,h,name,banner):
    im = Image.new('RGBA',(w,h),(18,25,37,255) if banner else (0,0,0,0))
    d = ImageDraw.Draw(im)
    if banner:
        for i in range(w):
            t=i/w
            d.line((i,0,i,h), fill=(int(15+16*t),int(29+25*t),int(42+23*t),255))
        d.polygon([(w*.68,0),(w,0),(w,h),(w*.48,h)],fill='#243b47')
        for i in range(3):
            x=int(w*(.68+i*.078));y=int(h*(.16+i*.055));cw=int(h*.42);ch=int(h*.64)
            d.rounded_rectangle((x,y,x+cw,y+ch),radius=int(h*.025),fill=['#455563','#925b43','#b69453'][i],outline='#e8d6ac',width=max(2,int(h*.008)))
            d.rounded_rectangle((x+cw*.10,y+ch*.10,x+cw*.90,y+ch*.70),radius=int(h*.012),outline='#e8d6ac',width=max(2,int(h*.005)))
            d.line((x+cw*.15,y+ch*.8,x+cw*.85,y+ch*.8),fill='#e8d6ac',width=max(2,int(h*.005)))
    x=int(w*(.055 if banner else .05)); y=int(h*(.18 if banner else .16)); z=int(h*.31 if banner else h*.46)
    d.polygon([(x+z*.5,y),(x+z,y+z*.23),(x+z*.9,y+z*.78),(x+z*.5,y+z),(x+z*.1,y+z*.78),(x,y+z*.23)],fill='#e4b65f')
    d.polygon([(x+z*.5,y+z*.19),(x+z*.79,y+z*.35),(x+z*.71,y+z*.66),(x+z*.5,y+z*.8),(x+z*.29,y+z*.66),(x+z*.21,y+z*.35)],fill='#182738')
    d.line((x+z*.28,y+z*.55,x+z*.72,y+z*.55),fill='#e4b65f',width=max(2,int(z*.07)))
    tx=x+z+int(w*.025)
    d.text((tx,y), 'FIXTURE',font=font(int(h*(.18 if banner else .23))),fill='#f7f1df' if banner else '#233b51')
    d.text((tx,y+int(h*(.20 if banner else .245))), 'GUILD',font=font(int(h*(.18 if banner else .23))),fill='#e4b65f' if banner else '#98682d')
    if banner:
        d.text((x,int(h*.75)),'CARDS  /  GAMES  /  COMMUNITY',font=font(int(h*.063)),fill='#e6e4de')
    im.save(out/name,optimize=True)
art(800,320,'fixture-logo.png',False)
art(1600,400,'fixture-desktop.png',True)
art(1200,600,'fixture-mobile.png',True)
if sys.argv[1]=='native':
    import shutil
    shutil.copyfile(out/'fixture-mobile.png','mobile/assets/images/fixture-sponsor-mobile.png')
    p=Path('mobile/src/screens/index.tsx')
    s=p.read_text()
    anchor='<Text style={styles.lede}>'
    assert anchor in s
    s=s.replace(anchor, '{config.screenshots.fixtures ? <Text style={styles.statusText}>Presented by Fixture Guild</Text> : null}\n          '+anchor,1)
    anchor="{homeSponsor && sponsorState ? <DirectSponsor"
    assert anchor in s
    s=s.replace(anchor,"{config.screenshots.fixtures ? <View style={{borderRadius:10,overflow:'hidden'}}><Image source={require('../../assets/images/fixture-sponsor-mobile.png')} style={{width:'100%',aspectRatio:2}} contentFit=\"contain\" accessibilityLabel=\"Fixture Guild, sample presenting partner\" /></View> : null}\n        "+anchor,1)
    s=s.replace("{promotion === 'admob' ?", "{!config.screenshots.fixtures && promotion === 'admob' ?").replace("{promotion === 'affiliate' ?", "{!config.screenshots.fixtures && promotion === 'affiliate' ?")
    p.write_text(s)
    p=Path('mobile/src/screenshots/fixtures.ts')
    p.write_text(p.read_text().replace("latest_daily_set_name: 'Marvel Super Heroes'", "latest_daily_set_name: 'Star Trek'"))
else:
    p=Path('daily-home.mjs')
    s=p.read_text()
    assert '<time datetime=' in s
    p.write_text(s.replace('<time datetime=', '<span class="fixture-presenter">Presented by Fixture Guild</span><time datetime=',1))
    p=Path('sponsorship.css')
    p.write_text(p.read_text()+'''
.fixture-presenter{display:block;font-size:.88rem;color:var(--muted,#597187);font-weight:600;margin:8px 0 12px}
[data-ad-slot="home"] .direct-sponsor{display:block;padding:0;border:0;overflow:hidden;border-radius:10px}
[data-ad-slot="home"] .direct-sponsor img{display:block;width:100%;height:auto;aspect-ratio:4/1;object-fit:contain;background:none;content:url('/assets/sponsors/fixture-desktop.png')}
[data-ad-slot="home"] .direct-sponsor-disclosure,[data-ad-slot="home"] .direct-sponsor-message,[data-ad-slot="home"] .direct-sponsor-cta{display:none}
[data-ad-slot="home"] .direct-sponsor-about{margin:4px 8px}
.sponsor-result .direct-sponsor{grid-template-columns:minmax(0,110px) 1fr auto}
@media(max-width:600px){[data-ad-slot="home"] .direct-sponsor img{aspect-ratio:2/1;content:url('/assets/sponsors/fixture-mobile.png')}}
''')
