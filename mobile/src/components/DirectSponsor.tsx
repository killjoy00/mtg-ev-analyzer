import { useEffect, useRef, useState, useCallback, type RefObject } from 'react';
import { Alert, AppState, Linking, Pressable, View, type ScrollView } from 'react-native';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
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
export function DirectSponsor({ creative, session, viewport, compact = false }: {
  creative: SponsorCreative; session: MobileSession; viewport: Viewport; compact?: boolean;
}) {
  useAppTheme();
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
      if (!alive || !active.current || AppState.currentState !== 'active' || !box.current || !viewport.current) { since.current = null; return; }
      if (pending) { since.current = null; return; }
      pending = true;
      box.current.measureInWindow((x, y, w, h) => {
        const nativeViewport = viewport.current?.getNativeScrollRef();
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
  }, [focused, visible, viewport, send]);
  if (!visible || !focused || !validSponsor(creative, creative.placement)) return null;
  const logo = creative.logo_path.startsWith('data:') ? creative.logo_path : 'https://packone.pro'+creative.logo_path;
  const showAbout = () => {
    Alert.alert('About this sponsorship', sponsorExplanation(creative.placement), [
      {text:'Close', style:'cancel'},
      {text:'Report inappropriate ad', onPress: () => {
        const url = sponsorReportUrl(creative);
        if (url) void Linking.openURL(url).catch(() => Alert.alert('Contact Pack One','Email admin@packone.pro with the sponsor and placement. No report was sent.'));
      }},
    ]);
  };
  return (
    <View ref={box} collapsable={false} style={{ borderColor: themeColor('line'), borderWidth: 1, borderRadius: 8, backgroundColor: themeColor('surface'), padding: compact ? 6 : 12, gap: compact ? 4 : 8 }}>
      <Text style={{color: themeColor('muted'), fontSize: compact ? 11 : 13, fontWeight: '600'}}>{creative.disclosure}</Text>
      <View style={{flexDirection:'row', flexWrap:'wrap', alignItems:'center', gap:8}}>
        <Image source={{uri:logo}} contentFit="contain" style={{width:compact?62:96,height:compact?24:38,backgroundColor:'#fff'}} accessibilityLabel={creative.sponsor} />
        {!compact && creative.message ? <Text style={{color:themeColor('ink'), flex:1, fontSize:14}}>{creative.message}</Text> : null}
        <Pressable accessibilityRole="link" accessibilityLabel={creative.cta+' (sponsored)'} style={{minHeight:44,justifyContent:'center'}} onPress={() => {
          if (!active.current || !validSponsor(creative, creative.placement)) return;
          if (!issued.current) { issued.current = true; send('rendered'); }
          if (!clicked.current) { clicked.current = true; send('click'); }
          void Linking.openURL(creative.destination).catch(() => undefined);
        }}><Text style={{color:themeColor('accentDark'),fontSize:13,fontWeight:'700'}}>{creative.cta} →</Text></Pressable>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="About or report this sponsorship" onPress={showAbout} style={{minHeight:44,justifyContent:'center',alignSelf:'flex-start'}}>
        <Text style={{color:themeColor('accentDark'),fontSize:compact?11:12,textDecorationLine:'underline'}}>About / report</Text>
      </Pressable>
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
