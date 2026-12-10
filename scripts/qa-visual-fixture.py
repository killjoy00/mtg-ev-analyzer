# Offline synthetic visual-review assets and preview-only source modifications.
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
# Native capture acceptance: fail rather than publish a blank or clipped creative.
if sys.argv[1]=='native-check':
    im=Image.open(sys.argv[2]).convert('RGB')
    w,h=im.size
    # Look only below the Daily heading; use the distinctive synthetic creative
    # corner colors, not the app's ordinary blue buttons or presenting logo.
    colors=((22,143,236),(100,183,245))
    pix=im.load()
    marks=[]
    for y in range(int(h*.45),h,2):
        for x in range(0,w,2):
            r,g,b=pix[x,y]
            if any(abs(r-a)<12 and abs(g-c)<12 and abs(b-d)<12 for a,c,d in colors):
                marks.append((x,y))
    assert len(marks)>w*h*.0005, 'Native sponsor creative absent or blank'
    left=min(x for x,y in marks); right=max(x for x,y in marks)
    top=min(y for x,y in marks); bottom=max(y for x,y in marks)
    print('Native sponsor creative bounds:',(left,top,right,bottom),'screen:',(w,h))
    assert right-left>w*.60, 'Sponsor graphic too narrow or clipped horizontally'
    assert h*.035<bottom-top<h*.23, 'Sponsor graphic height outside compact range'
    assert bottom<h*.91, 'Sponsor graphic extends into or beneath navigation'
    sys.exit(0)
root = Path.cwd()
out = root / 'assets/sponsors'
out.mkdir(parents=True, exist_ok=True)
fonts = ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf']
def font(n):
    for f in fonts:
        if Path(f).exists(): return ImageFont.truetype(f,n)
    return ImageFont.load_default(size=n)
# Clean blue-and-white generic creative, based on approved concept 1.
NAVY='#0a1d47'
BLUE='#168fec'
PALE_BLUE='#64b7f5'
def fitted(text, size, max_width):
    size=int(size)
    while size>10:
        f=font(size)
        b=f.getbbox(text)
        if b[2]-b[0]<=max_width: return f
        size-=1
    return font(size)
def center(d, text, box, size, color):
    f=fitted(text,size,box[2]-box[0]-12)
    d.text(((box[0]+box[2])/2,(box[1]+box[3])/2),text,font=f,fill=color,anchor='mm')
def logo_box(d, box, color, stacked=False):
    x,y,r,b=box
    h=b-y
    d.rounded_rectangle(box,radius=int(h*.075),outline=color,width=max(4,int(h*.025)))
    if stacked:
        center(d,'YOUR',(x,y+h*.08,r,y+h*.52),h*.40,color)
        center(d,'LOGO',(x,y+h*.48,r,b-h*.08),h*.40,color)
    else:
        center(d,'YOUR LOGO',(x+12,y,r-12,b),h*.58,color)
def wordmark(name,dark):
    im=Image.new('RGBA',(800,320),(0,0,0,0))
    d=ImageDraw.Draw(im)
    logo_box(d,(15,28,785,292),'#f5f9ff' if dark else NAVY)
    im.save(out/name,optimize=True)
def art(w,h,name,banner):
    if not banner:
        wordmark(name,False)
        return
    im=Image.new('RGBA',(w,h),'#f7f9fc')
    d=ImageDraw.Draw(im)
    if w/h>=3:
        d.polygon([(0,0),(180,0),(0,h)],fill=NAVY)
        d.polygon([(180,0),(228,0),(48,h),(0,h)],fill=BLUE)
        d.polygon([(w,0),(w,h),(w-180,h)],fill=NAVY)
        d.polygon([(w-28,0),(w,0),(w-180,h),(w-228,h)],fill=PALE_BLUE)
        logo_box(d,(265,75,580,325),NAVY,True)
        d.line((650,75,650,325),fill=NAVY,width=5)
        f=fitted('YOUR BRAND',119,730)
        d.text((710,156),'YOUR BRAND',font=f,fill=NAVY,anchor='lm')
        f=fitted('Your tagline or message here.',43,730)
        d.text((710,254),'Your tagline or message here.',font=f,fill=NAVY,anchor='lm')
    else:
        d.polygon([(0,0),(190,0),(0,265)],fill=NAVY)
        d.polygon([(190,0),(235,0),(0,315),(0,265)],fill=BLUE)
        d.polygon([(w,h),(w-190,h),(w,h-265)],fill=NAVY)
        d.polygon([(w-190,h),(w-235,h),(w,h-315),(w,h-265)],fill=PALE_BLUE)
        logo_box(d,(420,72,780,250),NAVY,True)
        center(d,'YOUR BRAND',(170,285,1030,438),123,NAVY)
        center(d,'Your tagline or message here.',(180,447,1020,525),42,NAVY)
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
    s=s.replace(anchor, '{config.screenshots.fixtures ? <Text style={styles.statusText}>Presented by Your Brand</Text> : null}\n          '+anchor,1)
    anchor="{homeSponsor && sponsorState ? <DirectSponsor"
    assert anchor in s
    s=s.replace(anchor,"{config.screenshots.fixtures ? <View style={{borderRadius:10,overflow:'hidden'}}><Image source={require('../../assets/images/fixture-sponsor-mobile.png')} style={{width:'100%',aspectRatio:2}} contentFit=\"contain\" accessibilityLabel=\"Your Brand, sample presenting partner\" /></View> : null}\n        "+anchor,1)
    s=s.replace("{promotion === 'admob' ?", "{!config.screenshots.fixtures && promotion === 'admob' ?").replace("{promotion === 'affiliate' ?", "{!config.screenshots.fixtures && promotion === 'affiliate' ?")
    p.write_text(s)
    p=Path('mobile/src/screenshots/fixtures.ts')
    p.write_text(p.read_text().replace("latest_daily_set_name: 'Marvel Super Heroes'", "latest_daily_set_name: 'Star Trek'"))
else:
    p=Path('daily-home.mjs')
    s=p.read_text()
    assert '<time datetime=' in s
    p.write_text(s.replace('<time datetime=', '<span class="fixture-presenter">Presented by Your Brand</span><time datetime=',1))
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
wordmark('fixture-logo.png',False)
wordmark('fixture-logo-dark.png',True)
for name, size in [('fixture-logo.png',(800,320)),('fixture-logo-dark.png',(800,320)),('fixture-desktop.png',(1600,400)),('fixture-mobile.png',(1200,600))]:
    with Image.open(out/name) as check:
        assert check.size==size
        if 'logo' in name: assert check.mode=='RGBA' and check.getpixel((0,0))[3]==0
if sys.argv[1]=='native':
    import shutil
    shutil.copyfile(out/'fixture-logo.png','mobile/assets/images/fixture-sponsor-logo.png')
    shutil.copyfile(out/'fixture-logo-dark.png','mobile/assets/images/fixture-sponsor-logo-dark.png')
    p=Path('mobile/src/screens/index.tsx')
    s=p.read_text()
    old='{config.screenshots.fixtures ? <Text style={styles.statusText}>Presented by Your Brand</Text> : null}'
    assert old in s
    s=s.replace(old,'',1)
    old='<Text style={styles.today}>{dailyDate(pacificDay(now))} Dailies</Text>'
    assert old in s
    s=s.replace(old,'''<View style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:8,flexShrink:1}}>
              <Text style={styles.today}>{dailyDate(pacificDay(now))} Dailies</Text>
              {config.screenshots.fixtures ? <View style={{flexDirection:'row',alignItems:'center',gap:7,borderLeftWidth:1,borderColor:colors.lineStrong,paddingLeft:8}}>
                <Text style={{color:colors.muted,fontSize:10,fontWeight:'700'}}>Presented by</Text>
                <Image source={require('../../assets/images/fixture-sponsor-logo.png')} style={{width:94,height:38,backgroundColor:'#fff',borderRadius:4}} contentFit="contain" accessibilityLabel="Your Brand" />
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
    old='<span class="fixture-presenter">Presented by Your Brand</span><time datetime="${day}">${dailyDate} Dailies</time>'
    assert old in s
    s=s.replace(old,'''<div class="fixture-date-row"><time datetime="${day}">${dailyDate} Dailies</time><span class="fixture-header-partner"><span>Presented by</span><img src="/assets/sponsors/fixture-logo.png" alt="Your Brand" width="108" height="43"></span></div>''',1)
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

# Final sponsor review: preserve the actual affiliate footprint. The web test
# measures the real affiliate slot before substituting the sponsored creative.
if sys.argv[1]=='web':
    p=Path('sponsorship.css')
    p.write_text(p.read_text()+'''
[data-ad-slot="home"][data-fixture-match-affiliate] .direct-sponsor{width:100%;height:100%;box-sizing:border-box;border-radius:0;position:relative;background:#f7f9fc}
[data-ad-slot="home"][data-fixture-match-affiliate] .direct-sponsor img{width:100%;height:100%;aspect-ratio:auto;object-fit:contain;border-radius:0;background:#f7f9fc}
''')
else:
    import shutil
    shutil.copyfile(out/'fixture-desktop.png','mobile/assets/images/fixture-sponsor-desktop.png')
    shutil.copyfile('assets/tcgplayer-logo-primary-stroke.webp','mobile/assets/images/fixture-affiliate-measure.webp')
    p=Path('mobile/src/screens/index.tsx')
    s=p.read_text()
    # Use the real affiliate component as the sizing element: its original
    # link, responsive wrap, padding and disclosure determine the exact height.
    # Only its visuals are replaced, with no external click target in fixtures.
    a=s.index('{config.screenshots.fixtures ? <View style={{borderRadius:10,overflow:')
    b=s.index(' : null}',a)+len(' : null}')
    s=s[:a]+s[b:]
    old="{!config.screenshots.fixtures && promotion === 'affiliate' ? ("
    assert s.count(old)==1
    s=s.replace(old,"{(config.screenshots.fixtures || promotion === 'affiliate') ? (",1)
    old='  const [promotionError, setPromotionError] = useState<string | null>(null);'
    assert s.count(old)==1
    s=s.replace(old,old+'\n  const [fixtureAffiliateSize, setFixtureAffiliateSize] = useState<{width:number;height:number} | null>(null);',1)
    old='<View style={styles.affiliatePromo}>'
    assert s.count(old)==1
    s=s.replace(old,'''<View style={[styles.affiliatePromo, config.screenshots.fixtures && {position:"relative",overflow:"hidden"}]}
            onLayout={config.screenshots.fixtures ? event => {
              const {width,height}=event.nativeEvent.layout;
              if (width>0 && height>0) setFixtureAffiliateSize(previous => previous?.width===width && previous?.height===height ? previous : {width,height});
            } : undefined}>''',1)
    old='accessibilityLabel="Shop Magic on TCGplayer, affiliate link"'
    assert s.count(old)==1
    s=s.replace(old,old+'\n              disabled={config.screenshots.fixtures}\n              importantForAccessibility={config.screenshots.fixtures?"no-hide-descendants":"auto"}',1)
    old='style={({ pressed }) => [styles.affiliateLink, pressed && styles.pressed]}'
    assert s.count(old)==1
    s=s.replace(old,'style={({ pressed }) => [styles.affiliateLink, pressed && styles.pressed, config.screenshots.fixtures && {opacity:0}]}',1)
    old='source="https://packone.pro/assets/tcgplayer-logo-primary-stroke.webp"'
    assert s.count(old)==1
    s=s.replace(old,"source={config.screenshots.fixtures ? require('../../assets/images/fixture-affiliate-measure.webp') : 'https://packone.pro/assets/tcgplayer-logo-primary-stroke.webp'}",1)
    old='<Text style={styles.affiliateDisclosure}>'
    assert s.count(old)==1
    s=s.replace(old,'<Text style={[styles.affiliateDisclosure,config.screenshots.fixtures && {opacity:0}]} accessibilityElementsHidden={config.screenshots.fixtures}>',1)
    old='{promotionError ? <Text accessibilityRole="alert" style={styles.promotionError}>'
    assert s.count(old)==1
    s=s.replace(old,'''{config.screenshots.fixtures && fixtureAffiliateSize ? <Image source={require('../../assets/images/fixture-sponsor-mobile.png')} style={{position:'absolute',top:0,left:0,width:Math.max(0,fixtureAffiliateSize.width-2),height:Math.max(0,fixtureAffiliateSize.height-2),backgroundColor:'#f7f9fc'}} contentFit="contain" accessibilityLabel="Your Brand, sample presenting partner" /> : null}
            {!config.screenshots.fixtures && promotionError ? <Text accessibilityRole="alert" style={styles.promotionError}>''',1)
    p.write_text(s)
