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

# V2: fit the official presenting-partner lockup into the real dated Daily heading.
# The fictional wordmark has a transparent light and dark treatment.
def wordmark(name, dark):
    im = Image.new('RGBA',(800,320),(0,0,0,0))
    d = ImageDraw.Draw(im)
    x,y,z=26,52,216
    gold='#e4b65f' if dark else '#b38339'
    ink='#eaf2f8' if dark else '#233b51'
    d.polygon([(x+z*.5,y),(x+z,y+z*.23),(x+z*.9,y+z*.78),(x+z*.5,y+z),(x+z*.1,y+z*.78),(x,y+z*.23)],fill=gold)
    d.polygon([(x+z*.5,y+z*.19),(x+z*.79,y+z*.35),(x+z*.71,y+z*.66),(x+z*.5,y+z*.8),(x+z*.29,y+z*.66),(x+z*.21,y+z*.35)],fill='#182738')
    d.line((x+z*.28,y+z*.55,x+z*.72,y+z*.55),fill=gold,width=15)
    d.text((272,44),'FIXTURE',font=font(105),fill=ink)
    d.text((272,153),'GUILD',font=font(105),fill=gold)
    im.save(out/name,optimize=True)
wordmark('fixture-logo.png',False)
wordmark('fixture-logo-dark.png',True)
if sys.argv[1]=='native':
    import shutil
    shutil.copyfile(out/'fixture-logo.png','mobile/assets/images/fixture-sponsor-logo.png')
    shutil.copyfile(out/'fixture-logo-dark.png','mobile/assets/images/fixture-sponsor-logo-dark.png')
    p=Path('mobile/src/screens/index.tsx')
    s=p.read_text()
    old='{config.screenshots.fixtures ? <Text style={styles.statusText}>Presented by Fixture Guild</Text> : null}'
    assert old in s
    s=s.replace(old,'',1)
    old='<Text style={styles.today}>{dailyDate(pacificDay(now))} Dailies</Text>'
    assert old in s
    s=s.replace(old,'''<View style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:8,flexShrink:1}}>
              <Text style={styles.today}>{dailyDate(pacificDay(now))} Dailies</Text>
              {config.screenshots.fixtures ? <View style={{flexDirection:'row',alignItems:'center',gap:7,borderLeftWidth:1,borderColor:colors.lineStrong,paddingLeft:8}}>
                <Text style={{color:colors.muted,fontSize:10,fontWeight:'700'}}>Presented by</Text>
                <Image source={require('../../assets/images/fixture-sponsor-logo.png')} style={{width:94,height:38,backgroundColor:'#fff',borderRadius:4}} contentFit="contain" accessibilityLabel="Fixture Guild" />
              </View> : null}
            </View>''',1)
    p.write_text(s)
    p=Path('mobile/src/components/DirectSponsor.tsx')
    s=p.read_text()
    old='''      <Text style={{color: themeColor('muted'), fontSize: compact ? 11 : 13, fontWeight: '600'}}>{creative.disclosure}</Text>'''
    assert old in s
    s=s.replace(old,'''      <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8}}>
        <Text style={{color:themeColor('muted'),fontSize:compact?11:13,fontWeight:'600',flex:1}}>{creative.disclosure}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="About or report this sponsorship" onPress={showAbout} style={{width:44,height:44,alignItems:'center',justifyContent:'center'}}>
          <View style={{width:18,height:18,borderWidth:1,borderColor:themeColor('muted'),borderRadius:9,alignItems:'center',justifyContent:'center'}}><Text style={{color:themeColor('muted'),fontSize:12,fontWeight:'700',lineHeight:15}}>i</Text></View>
        </Pressable>
      </View>''',1)
    a=s.index('      <Pressable accessibilityRole="button" accessibilityLabel="About or report this sponsorship" onPress={showAbout} style={{minHeight:44')
    b=s.index('</Pressable>',a)+len('</Pressable>')
    s=s[:a]+s[b:]
    s=s.replace("width:compact?62:96,height:compact?24:38","width:compact?62:128,height:compact?24:51")
    p.write_text(s)
else:
    p=Path('daily-home.mjs')
    s=p.read_text()
    old='<span class="fixture-presenter">Presented by Fixture Guild</span><time datetime="${day}">${dailyDate} Dailies</time>'
    assert old in s
    s=s.replace(old,'''<div class="fixture-date-row"><time datetime="${day}">${dailyDate} Dailies</time><span class="fixture-header-partner"><span>Presented by</span><img src="/assets/sponsors/fixture-logo.png" alt="Fixture Guild" width="108" height="43"></span></div>''',1)
    p.write_text(s)
    p=Path('daily-home.css')
    s=p.read_text()
    assert '.daily-home-heading time' in s
    p.write_text(s.replace('.daily-home-heading time','.daily-home-heading .fixture-date-row'))
    p=Path('sponsorship-client.mjs')
    s=p.read_text()
    assert "summary.textContent='About / report'" in s
    p.write_text(s.replace("summary.textContent='About / report'","summary.textContent='i';summary.title='About this sponsorship'"))
    p=Path('sponsorship.css')
    p.write_text(p.read_text()+'''
/* V2: one dated, ruled co-branding line instead of an orphan attribution. */
.daily-home-heading .fixture-date-row{display:flex;align-items:center;gap:18px;min-width:0;white-space:normal;padding-block:6px}
.fixture-date-row time{border:0!important;padding:0!important;white-space:nowrap;font-weight:700;font-size:15px}
.fixture-header-partner{display:inline-flex;align-items:center;gap:9px;padding-left:15px;border-left:1px solid var(--line-strong);min-width:0}
.fixture-header-partner>span{font-size:11px;font-weight:600;white-space:nowrap;letter-spacing:0;color:var(--muted)}
.fixture-header-partner img{display:block;width:108px;height:43px;object-fit:contain}
html[data-theme="dark"] .fixture-header-partner img{content:url('/assets/sponsors/fixture-logo-dark.png')}
/* A genuine sponsor card with a compact, discoverable information control. */
.direct-sponsor{position:relative}
.direct-sponsor-about{margin:0!important}
.direct-sponsor-about:not([open]){position:absolute;top:0;right:0}
.direct-sponsor-about[open]{position:static;padding:12px 8px 8px;border-top:1px solid var(--line);grid-column:1/-1}
.direct-sponsor-about summary{position:absolute;right:3px;top:3px;width:44px;height:44px;display:grid;place-items:center;list-style:none;text-decoration:none;font-size:0!important;color:var(--muted);z-index:2}
.direct-sponsor-about:not([open]) summary{top:0;right:0}
.direct-sponsor-about summary::-webkit-details-marker{display:none}
.direct-sponsor-about summary::marker{content:""}
.direct-sponsor-about summary::after{content:"i";display:grid;place-items:center;border:1px solid currentColor;border-radius:50%;font:700 12px/1 var(--sans,Arial,sans-serif);width:19px;height:19px}
.direct-sponsor-about:not([open]) summary::after{position:absolute;top:12px;right:12px}
.sponsor-result .direct-sponsor{grid-template-columns:144px minmax(0,1fr);grid-template-rows:auto auto;column-gap:17px;row-gap:3px;padding:12px 52px 12px 14px;align-items:center;background:var(--surface)}
.sponsor-result .direct-sponsor img{grid-column:1;grid-row:1/3;width:144px;height:58px;background:transparent;border-radius:0}
html[data-theme="dark"] .sponsor-result .direct-sponsor img{content:url('/assets/sponsors/fixture-logo-dark.png')}
.sponsor-result .direct-sponsor-disclosure{grid-column:2;grid-row:1;font-size:14px;line-height:1.25;font-weight:700;opacity:1;letter-spacing:0;align-self:end;color:var(--ink)}
.sponsor-result .direct-sponsor-message{display:none}
.sponsor-result .direct-sponsor-cta{grid-column:2;grid-row:2;color:var(--blue,var(--ink));align-self:start;font-size:13px;line-height:1.4;justify-self:start;padding-block:4px;text-decoration:none}
.sponsor-result .direct-sponsor-cta:hover{text-decoration:underline}
.sponsor-result .direct-sponsor-about:not([open]){top:0;right:0}
.sponsor-result .direct-sponsor-about[open]{grid-row:3}
[data-ad-slot="home"] .direct-sponsor-about summary::after{background:#182738;color:#f4f7f9;border-color:#c3d2dc}
[data-ad-slot="home"] .direct-sponsor-about[open]{padding:12px}
@media(max-width:600px){
 .daily-home-heading .fixture-date-row{gap:10px;padding-block:6px}
 .fixture-date-row time{font-size:13px}
 .fixture-header-partner{padding-left:8px;gap:4px}
 .fixture-header-partner>span{font-size:10px}
 .fixture-header-partner img{width:76px;height:31px}
 .daily-home>.daily-home-progress-line{align-items:center}
 .sponsor-result .direct-sponsor{grid-template-columns:105px minmax(0,1fr);padding:10px 44px 10px 10px;column-gap:10px}
 .sponsor-result .direct-sponsor img{width:105px;height:42px}
 .sponsor-result .direct-sponsor-disclosure{font-size:13px}
}
@media(max-width:510px){
 .daily-home-heading .fixture-date-row{flex-direction:column;align-items:flex-start;gap:1px;padding-block:7px}
 .fixture-header-partner{border:0;padding-left:0;gap:5px}
 .fixture-header-partner img{width:92px;height:37px}
 .fixture-header-partner>span{font-size:11px}
 .daily-home>.daily-home-progress-line{align-self:stretch;align-items:flex-start;padding-top:9px}
}
''')

if sys.argv[1]=='web':
    p=Path('sponsorship.css')
    p.write_text(p.read_text()+'''
/* Keep the info hit target inside the card's padding box, not the grid track. */
.direct-sponsor .direct-sponsor-about:not([open]){position:absolute;inset:0;grid-column:auto;grid-row:auto;margin:0!important;pointer-events:none}
.direct-sponsor .direct-sponsor-about summary{position:absolute;right:3px;top:3px;margin:0;padding:0;pointer-events:auto}
.direct-sponsor .direct-sponsor-about:not([open]) summary::after{position:static}
.direct-sponsor .direct-sponsor-about[open]{pointer-events:auto}
.daily-home-heading .fixture-date-row time{text-align:left;align-self:flex-start;margin:0;justify-content:flex-start}
@media(min-width:601px){
 .daily-home-heading .fixture-date-row time{align-self:center}
 .fixture-header-partner img{width:128px;height:51px}
 .fixture-header-partner>span{font-size:12px}
}
@media(max-width:510px){
 .fixture-date-row .fixture-header-partner{padding-left:0;align-self:flex-start}
}
''')

if sys.argv[1]=='web':
    p=Path('sponsorship.css')
    p.write_text(p.read_text()+'''
@media(max-width:600px){
 .sponsor-result .direct-sponsor{padding-right:54px}
 .sponsor-result .direct-sponsor-disclosure{min-width:0;overflow-wrap:anywhere}
}
''')
