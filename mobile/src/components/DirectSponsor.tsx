import { useEffect, useRef, useState, useCallback, type RefObject } from 'react';
import { Alert, AppState, Linking, Pressable, View, useWindowDimensions, type ScrollView } from 'react-native';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { config } from '@/src/config';
import { ensureGuestSession } from '@/src/api/guest';
import { Text } from '@/src/components/Text';
import { themeColor, useAppTheme } from '@/src/appearance';
import { readSession, subscribeSession, type MobileSession } from '@/src/storage/session';
import { loadSponsors, recordSponsor, sponsorSessionMatches, validSponsor, sponsorReportUrl, sponsorExplanation, type SponsorCreative } from '@/src/api/sponsorships';

type Viewport = RefObject<ScrollView | null>;
function useFocused() {
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => { setFocused(true); return () => setFocused(false); }, []));
  return focused;
}
export function DirectSponsor({ creative, session, viewport, windowViewport, compact = false }: {
  creative: SponsorCreative; session: MobileSession; viewport?: Viewport; windowViewport?: RefObject<View | null>; compact?: boolean;
}) {
  const theme = useAppTheme();
  const { width } = useWindowDimensions();
  const [failedAsset,setFailedAsset]=useState<string|null>(null);
  const focused = useFocused(), box = useRef<View>(null);
  const [verified, setVerified] = useState<{creative: SponsorCreative; session: MobileSession} | null>(null);
  const visible = verified?.creative === creative && verified.session === session;
  const issued = useRef(false), measured = useRef(false), clicked = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const active = useRef(false), since = useRef<number | null>(null);
  const send = useCallback((kind: 'rendered' | 'viewable' | 'click') => {
    queue.current = queue.current.then(() => recordSponsor(session, creative, kind)).catch(() => undefined);
  }, [session, creative]);
  useEffect(() => {
    let alive = true, invalidated = false;
    active.current = false;
    if (!validSponsor(creative, creative.placement)) return;
    const invalidate = () => { invalidated = true; active.current = false; setVerified(null); };
    // Subscribe before reading: a stale asynchronous session result must
    // never restore a creative after a sign-in/out or account change.
    const unsub = subscribeSession(current => { if (!sponsorSessionMatches(current, session)) invalidate(); });
    void readSession().then(current => {
      if (!alive || invalidated) return;
      active.current = sponsorSessionMatches(current, session);
      setVerified(active.current ? {creative, session} : null);
    }).catch(() => { if (alive && !invalidated) invalidate(); });
    const expiry = setTimeout(invalidate, Math.max(0, Date.parse(creative.expires_at) - Date.now()));
    return () => { alive = false; active.current = false; unsub(); clearTimeout(expiry); };
  }, [creative, session]);
  useEffect(() => {
    if (!focused || !visible) return;
    let alive = true, pending = false;
    since.current = null;
    const sample = () => {
      if (!alive || !active.current || AppState.currentState !== 'active' || !box.current || (!viewport?.current&&!windowViewport?.current)) { since.current = null; return; }
      if (pending) { since.current = null; return; }
      pending = true;
      box.current.measureInWindow((x, y, w, h) => {
        const nativeViewport = viewport?.current?.getNativeScrollRef() ?? windowViewport?.current;
        if (!alive || !nativeViewport) { pending = false; since.current = null; return; }
        nativeViewport.measureInWindow((vx: number, vy: number, vw: number, vh: number) => {
          pending = false;
          if (!alive || !active.current || AppState.currentState !== 'active' || !w || !h || !vw || !vh) { since.current = null; return; }
          if (!issued.current) { issued.current = true; send('rendered'); }
          const overlap = Math.max(0, Math.min(x+w,vx+vw)-Math.max(x,vx))*Math.max(0, Math.min(y+h,vy+vh)-Math.max(y,vy));
          if (overlap/(w*h) < .5) { since.current = null; return; }
          const now = Date.now(); if (since.current === null) since.current = now;
          if (!measured.current && now-since.current >= 1000) { measured.current = true; send('viewable'); }
        });
      });
    };
    const timer = setInterval(sample, 250); sample();
    const app = AppState.addEventListener('change', () => { since.current = null; });
    return () => { alive = false; clearInterval(timer); app.remove(); since.current = null; };
  }, [focused, visible, viewport, windowViewport, send]);
  if (!visible || !focused || !validSponsor(creative, creative.placement)) return null;
  const presenting=creative.presentation;
  const header=creative.placement==='presenting_home',leaderboard=creative.placement==='leaderboard';
  const result=Boolean(presenting&&creative.placement.startsWith('daily_result:'));
  const banner=presenting&&creative.placement==='home_banner';
  const path=leaderboard
    ? (theme==='dark'&&presenting?.leaderboard_dark_logo_path)||presenting?.leaderboard_logo_path
    : (theme==='dark'&&presenting?.dark_logo_path)||creative.logo_path;
  const darkMark=theme==='dark'&&(leaderboard?presenting?.leaderboard_dark_logo_path:presenting?.dark_logo_path);
  const uri=(p:string)=>p.startsWith('data:')?p:'https://packone.pro'+p;
  const bannerPath=banner?(width<=600?presenting.mobile_banner_path:presenting.desktop_banner_path):null;
  const showAbout = () => {
    if (!active.current || !validSponsor(creative,creative.placement)) return;
    Alert.alert('About this sponsorship', sponsorExplanation(creative.placement), [
      {text:'Close', style:'cancel'},
      {text:'Report inappropriate ad', onPress: () => {
        const url = sponsorReportUrl(creative);
        if (url) void Linking.openURL(url).catch(() => Alert.alert('Contact Pack One','Email admin@packone.pro with the sponsor and placement. No report was sent.'));
      }},
    ]);
  };
  const openSponsor=()=>{
    if (!active.current || !validSponsor(creative, creative.placement)) return;
    if (!issued.current) { issued.current = true; send('rendered'); }
    if (!clicked.current) { clicked.current = true; send('click'); }
    void Linking.openURL(creative.destination).catch(() => Alert.alert('Couldn’t open the sponsor’s site','Try again.'));
  };
  const info=<Pressable accessibilityRole="button" accessibilityLabel="About or report this sponsorship" onPress={showAbout}
    style={{width:44,minHeight:44,alignItems:'center',justifyContent:'center',flexShrink:0}}>
    <View style={{width:19,height:19,borderRadius:10,borderWidth:1,borderColor:themeColor('muted'),backgroundColor:themeColor('surface'),alignItems:'center',justifyContent:'center'}}>
      <Text accessible={false} style={{color:themeColor('muted'),fontSize:12,fontWeight:'800'}}>i</Text>
    </View>
  </Pressable>;
  const mark=(w:number,h:number)=>path&&failedAsset!==path?<Image source={{uri:uri(path)}} contentFit="contain"
    onError={()=>setFailedAsset(path)} style={{width:w,height:h,borderRadius:3,backgroundColor:darkMark?'transparent':'#fff'}} accessibilityLabel={creative.sponsor}/>:null;
  const card={borderColor:themeColor('line'),borderWidth:1,borderRadius:8,backgroundColor:themeColor('surface')};
  if(header) return <View ref={box} collapsable={false} accessible accessibilityLabel={creative.disclosure}
    style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:5,maxWidth:'100%'}}>
    <Text style={{color:themeColor('muted'),fontSize:12,fontWeight:'600'}}>Presented by</Text>
    {mark(70,28)||<Text style={{color:themeColor('ink'),fontSize:12,fontWeight:'700',flexShrink:1}}>{creative.sponsor}</Text>}
  </View>;
  if(bannerPath&&failedAsset!==bannerPath) return <View ref={box} collapsable={false} style={{width:'100%',position:'relative'}}>
    <Pressable accessibilityRole="link" accessibilityLabel={'Visit '+creative.sponsor+' (sponsored)'} onPress={openSponsor}>
      <Image source={{uri:uri(bannerPath)}} contentFit="contain" onError={()=>setFailedAsset(bannerPath)}
        style={{width:'100%',aspectRatio:width<=600?2:4,borderRadius:8,backgroundColor:themeColor('surface')}}/>
    </Pressable>
    <View style={{position:'absolute',right:0,top:0}}>{info}</View>
  </View>;
  if(leaderboard) return <View ref={box} collapsable={false} style={{...card,borderLeftWidth:3,borderLeftColor:themeColor('accent'),paddingLeft:12,paddingRight:2,paddingVertical:5,flexDirection:'row',alignItems:'center',gap:8}}>
    <Pressable accessibilityRole="link" accessibilityLabel={'Presented by '+creative.sponsor+' (sponsored)'} onPress={openSponsor}
      style={{flex:1,minHeight:44,flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:9}}>
      {mark(36,36)}<View style={{flex:1,minWidth:100}}><Text style={{color:themeColor('muted'),fontSize:12}}>Presented by</Text>
        <Text style={{color:themeColor('ink'),fontSize:16,fontWeight:'800'}}>{creative.sponsor}</Text></View>
    </Pressable>{info}
  </View>;
  if(result) return <View ref={box} collapsable={false} style={{...card,padding:8,flexDirection:'row',alignItems:'center',gap:9}}>
    {mark(90,36)}<View style={{flex:1,minWidth:0}}>
      <Text style={{color:themeColor('muted'),fontSize:13,fontWeight:'600'}}>{creative.disclosure}</Text>
      <Pressable accessibilityRole="link" accessibilityLabel={'Visit '+creative.sponsor+' (sponsored)'} style={{minHeight:44,justifyContent:'center'}} onPress={openSponsor}>
        <Text style={{color:themeColor('accentDark'),fontSize:13,fontWeight:'700'}}>Visit {creative.sponsor} →</Text>
      </Pressable>
    </View>{info}
  </View>;
  return (
    <View ref={box} collapsable={false} style={{ ...card, padding: compact ? 6 : 12, gap: compact ? 4 : 8 }}>
      <View style={{flexDirection:'row',alignItems:'center',gap:4}}>
        <Text style={{color:themeColor('muted'),flex:1,fontSize:compact?11:13,fontWeight:'600'}}>{creative.disclosure}</Text>{info}
      </View>
      <View style={{flexDirection:'row', flexWrap:'wrap', alignItems:'center', gap:8}}>
        {mark(compact?62:96,compact?24:38)}
        {!compact && creative.message ? <Text style={{color:themeColor('ink'), flex:1, fontSize:14}}>{creative.message}</Text> : null}
        <Pressable accessibilityRole="link" accessibilityLabel={creative.cta+' (sponsored by '+creative.sponsor+')'} style={{minHeight:44,justifyContent:'center'}} onPress={openSponsor}>
          <Text style={{color:themeColor('accentDark'),fontSize:13,fontWeight:'700'}}>{creative.cta} →</Text>
        </Pressable>
      </View>
    </View>
  );
}

type ResultProps = { session: MobileSession; runId: string; environment: string; viewport: Viewport };
export function DailyResultSponsor(props: ResultProps) {
  const focused = useFocused();
  // A new run/focus starts an empty result boundary, never stale creative.
  return focused ? <FocusedResultSponsor key={props.runId+':'+props.environment} {...props}/> : null;
}
function FocusedResultSponsor({ session, runId, environment, viewport }: ResultProps) {
  const [result, setResult] = useState<{creative: SponsorCreative; session: MobileSession} | null>(null);
  useEffect(() => {
    let live = true, version = 0;
    const clear = () => { version++; setResult(null); };
    const reload = () => {
      const generation = ++version;
      if (AppState.currentState !== 'active') return;
      void loadSponsors(session, 'result', runId).then(data => {
        if (live && version === generation) {
          const creative = data['daily_result:'+environment];
          setResult(creative ? {creative, session} : null);
        }
      }).catch(() => undefined);
    };
    const unsub = subscribeSession(clear);
    const app = AppState.addEventListener('change', next => { clear(); if (next === 'active') reload(); });
    reload();
    return () => { live=false; unsub(); app.remove(); };
  }, [session, runId, environment]);
  const creative = result?.session === session ? result.creative : null;
  return creative ? <DirectSponsor key={creative.view_id} creative={creative} session={session} viewport={viewport}/> : null;
}

/** A separate, opt-in reserved leaderboard placement. Never use a home or
 * result creative as attribution, and clear on focus/account/app changes. */
export function LeaderboardSponsor({viewport}:{viewport:RefObject<View|null>}) {
  const focused=useFocused();
  return focused&&config.sponsorshipsEnabled?<FocusedLeaderboardSponsor viewport={viewport}/>:null;
}
function FocusedLeaderboardSponsor({viewport}:{viewport:RefObject<View|null>}) {
  const [state,setState]=useState<{creative:SponsorCreative;session:MobileSession}|null>(null);
  useEffect(()=>{
    let alive=true,generation=0;
    const clear=()=>{generation++;setState(null);};
    const reload=async()=>{
      const turn=++generation;
      if(AppState.currentState!=='active')return;
      try{
        const session=await ensureGuestSession();
        const result=await loadSponsors(session,'leaderboard');
        if(alive&&turn===generation)setState(result.leaderboard?{creative:result.leaderboard,session}:null);
      }catch{/* Fail closed. */}
    };
    const unsubscribe=subscribeSession(clear);
    const app=AppState.addEventListener('change',next=>{clear();if(next==='active')void reload();});
    void reload();
    return ()=>{alive=false;unsubscribe();app.remove();};
  },[]);
  return state?<DirectSponsor key={state.creative.view_id} creative={state.creative} session={state.session} windowViewport={viewport}/>:null;
}
