import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/src/components/Text';
import { themedStyles } from '@/src/appearance';
import { colors, spacing } from '@/src/theme';
import { config } from '@/src/config';
import { membershipSessionKey } from '@/src/api/patreon';
import { GOOGLE_PLAY_ELITE_PRODUCT_ID, GOOGLE_PLAY_MANAGE_URL, loadNativeGooglePlaySubscriptionStatus,
  validPlayToken, verifyNativeGooglePlaySubscription, type NativeGooglePlayStatus } from '@/src/api/google-play-subscriptions';
import { getAvailableGooglePlayPurchases, useGooglePlayStore, type PlayPurchase } from '@/src/iap/google-play-store';
import { elitePlayPurchases, monthlyPlayOffer, playPurchaseCanVerify } from '@/src/iap/google-play-offer';
import { readSession, subscribeSession, type MobileSession } from '@/src/storage/session';
import { useAppResume } from '@/src/hooks/useAppResume';

type Owner = { session: MobileSession; key: string; binding: string; epoch: number };
type State = { status: NativeGooglePlayStatus | null; signedIn: boolean; busy: boolean; message: string | null };
const initial: State = {status:null,signedIn:false,busy:false,message:null};
type Billing = State & { connected: boolean; price: string | null; buy: () => Promise<void>; restore: () => Promise<void>; refresh: () => Promise<void> };
const Context = createContext<Billing | null>(null);
const RESYNC_MS = 6 * 60 * 60 * 1000;
const safeError = 'Couldn’t verify your subscription. Check status or restore purchases.';
const enabled = () => Platform.OS === 'android' && config.googlePlayBilling?.enabled === true && !config.screenshots.fixtures;

export function GooglePlayBillingRoot({ children }: {children: ReactNode}) {
  return enabled() ? <EnabledBilling>{children}</EnabledBilling> : <>{children}</>;
}
function EnabledBilling({children}: {children: ReactNode}) {
  const [state,setState] = useState<State>(initial);
  const epoch = useRef(0), mounted = useRef(true), running = useRef(false);
  const checkout = useRef<Owner | null>(null), owner = useRef<Owner | null>(null);
  const last = useRef<{key:string;at:number}|null>(null);
  const inFlight = useRef(new Map<string,Promise<void>>());
  const current = useCallback(async (expected: Owner) => {
    const key = membershipSessionKey(await readSession().catch(()=>null));
    return mounted.current && epoch.current === expected.epoch && key === expected.key;
  }, []);
  const show = useCallback((expected: Owner, status: NativeGooglePlayStatus, message: string | null) => {
    if (mounted.current && epoch.current === expected.epoch)
      setState(s => ({...s,status,signedIn:true,message}));
  }, []);
  const verify = useCallback(async (purchase: PlayPurchase, expected: Owner, allowUnbound: boolean) => {
    if (!validPlayToken(purchase.purchaseToken) || !playPurchaseCanVerify(purchase,expected.binding,allowUnbound))
      throw new Error('This purchase belongs to another account or needs support.');
    const token = purchase.purchaseToken;
    const requestKey=expected.key+':'+token;
    const existing = inFlight.current.get(requestKey);
    if (existing) { await existing; return; }
    const work = (async () => {
      if (!await current(expected)) return;
      const result = await verifyNativeGooglePlaySubscription(expected.session,token);
      if (!await current(expected)) return;
      show(expected,result,result.processing ? 'Google Play is still confirming your purchase.' :
        result.subscription.active ? 'Elite access is active.' :
          result.subscription.status === 'pending' ? 'Your payment is pending.' : 'Purchase checked. Elite is not active through Google Play.');
    })();
    inFlight.current.set(requestKey,work);
    try { await work; } finally { if (inFlight.current.get(requestKey) === work) inFlight.current.delete(requestKey); }
  },[current,show]);
  const handlePurchase = useCallback(async (purchase: PlayPurchase) => {
    // A callback without the account captured at launch cannot authorize an
    // attachment. Foreground sync or an explicit Restore will handle it.
    const expected = checkout.current;
    if (!expected) return;
    try { await verify(purchase,expected,true); }
    catch { if (await current(expected)) setState(s => ({...s,message:safeError})); }
    finally {
      if (checkout.current === expected) checkout.current = null;
      if (await current(expected)) setState(s => ({...s,busy:false}));
    }
  },[verify,current]);
  const store = useGooglePlayStore({
    onPurchaseSuccess: purchase => { void handlePurchase(purchase); },
    onPurchaseError: error => {
      const expected = checkout.current;
      if (error.code === 'purchase-in-progress' || !expected) return;
      checkout.current = null;
      void current(expected).then(ok => { if (ok) setState(s => ({...s,busy:false,message:
        error.code === 'user-cancelled' ? null : 'Purchase not completed. If you already paid, restore purchases.'})); });
    },
  });
  const storeRef = useRef(store);
  useEffect(() => { storeRef.current=store; },[store]);
  const refresh = useCallback(async (auto = false) => {
    if (running.current || checkout.current) return;
    const ticket = epoch.current;
    running.current = true;
    const alive = () => mounted.current && epoch.current === ticket;
    setState(s => ({...s,busy:true}));
    try {
      const session = await readSession(), key = membershipSessionKey(session);
      if (!alive()) return;
      if (!session || !key) { owner.current=null;setState(initial);return; }
      const status = await loadNativeGooglePlaySubscriptionStatus(session);
      const currentKey=membershipSessionKey(await readSession());
      if (!alive() || currentKey !== key) return;
      const binding = status.account_binding;
      if (!status.configured || !binding) {
        owner.current=null;setState({status,signedIn:true,busy:false,message:null});return;
      }
      const expected = {session,key,binding,epoch:ticket};owner.current=expected;
      show(expected,status,null);
      if (storeRef.current.connected) {
        if (status.checkout_allowed) await storeRef.current.fetchProducts({skus:[GOOGLE_PLAY_ELITE_PRODUCT_ID],type:'subs'});
        if (auto && await current(expected) && (!last.current || last.current.key!==key || Date.now()-last.current.at>=RESYNC_MS)) {
          let failed=false;
          for (const purchase of elitePlayPurchases(await getAvailableGooglePlayPurchases())) {
            if (!playPurchaseCanVerify(purchase,binding,false)) continue;
            try { await verify(purchase,expected,false); } catch { failed=true; }
          }
          if (!failed && await current(expected)) last.current={key,at:Date.now()};
        }
      }
    } catch {
      if (alive()) { owner.current=null;setState(s => ({...s,status:null,message:safeError})); }
    } finally {
      running.current=false;
      if (alive()) setState(s => ({...s,busy:false}));
    }
  },[current,show,verify]);
  // Recheck account state on every identity change; never retain a checkout
  // reference from an old signed-in session. Wait for stale I/O to drain.
  useEffect(() => {
    mounted.current=true;
    let timer: ReturnType<typeof setTimeout> | null=null;
    const recheck = () => {
      epoch.current++;owner.current=null;checkout.current=null;last.current=null;
      setState(initial);
      const attempt = () => {
        if (!mounted.current) return;
        if (running.current) timer=setTimeout(attempt,100);
        else void refresh(true);
      };
      if(timer)clearTimeout(timer);
      attempt();
    };
    const unsubscribe=subscribeSession(recheck);
    recheck();
    return () => {mounted.current=false;if(timer)clearTimeout(timer);unsubscribe();};
  },[refresh]);
  useEffect(() => {
    if (!store.connected) return;
    // Defer connection-triggered work and cancel it if the connection changes.
    // The async refresh owns the loading state and identity generation.
    const timer=setTimeout(()=>{void refresh(true);},0);
    return ()=>clearTimeout(timer);
  },[store.connected,refresh]);
  useAppResume(() => refresh(true));

  const buy = useCallback(async () => {
    if (running.current || checkout.current) return;
    const expected=owner.current;
    if (!expected || !storeRef.current.connected) return;
    // Take the operation lock before awaiting identity, so two rapid taps
    // cannot both open a native purchase flow.
    running.current=true;
    try {
      if(!await current(expected))return;
      setState(s=>({...s,busy:true,message:null}));
      // Refresh eligibility immediately before launching. Check the device
      // too: a different Pack One account can already own a Play purchase.
      const status=await loadNativeGooglePlaySubscriptionStatus(expected.session);
      if (!await current(expected)) return;
      show(expected,status,null);
      if (!status.checkout_allowed || status.account_binding!==expected.binding) return;
      const purchases=elitePlayPurchases(await getAvailableGooglePlayPurchases());
      if (purchases.length) {
        show(expected,status,'A purchase already exists in Google Play. Restore it using the original Pack One account.');
        return;
      }
      const offer=monthlyPlayOffer(storeRef.current.subscriptions);
      if (!offer || !await current(expected)) return;
      checkout.current=expected;
      await storeRef.current.requestPurchase({type:'subs',request:{google:{skus:[GOOGLE_PLAY_ELITE_PRODUCT_ID],
        obfuscatedAccountId:expected.binding,subscriptionOffers:[{sku:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerToken:offer.offerToken}]}}});
      // The SDK delivers the actual outcome through listeners. Do not
      // acknowledge locally or infer success from requestPurchase.
    } catch {
      if (checkout.current===expected) checkout.current=null;
      if (await current(expected)) setState(s=>({...s,message:'Purchase not completed. If you already paid, restore purchases.'}));
    } finally {
      running.current=false;
      if (await current(expected)) setState(s=>({...s,busy:Boolean(checkout.current)}));
    }
  },[current,show]);
  const restore=useCallback(async () => {
    if (running.current) return;
    const expected=owner.current;
    if (!expected || !storeRef.current.connected) return;
    running.current=true;
    if(!await current(expected)){running.current=false;return;}
    // Restore is also a recovery path for a lost callback. It does not start
    // a new charge and still checks server ownership for every token.
    checkout.current=null;
    setState(s=>({...s,busy:true,message:null}));
    try {
      const purchases=elitePlayPurchases(await getAvailableGooglePlayPurchases());
      if (!purchases.length) { if(await current(expected))setState(s=>({...s,message:'No current Google Play purchases were found.'}));return; }
      let matched=0,failed=false;
      for(const purchase of purchases) {
        if(!playPurchaseCanVerify(purchase,expected.binding,true)){failed=true;continue;}
        try{await verify(purchase,expected,true);matched++;}catch{failed=true;}
      }
      if(await current(expected)&&(failed||!matched))setState(s=>({...s,message:'Some purchases could not be linked. Use the original Pack One account or contact support.'}));
    }catch{if(await current(expected))setState(s=>({...s,message:safeError}));}
    finally{running.current=false;if(await current(expected))setState(s=>({...s,busy:false}));}
  },[current,verify]);
  const offer=monthlyPlayOffer(store.subscriptions);
  return <Context.Provider value={{...state,connected:store.connected,price:offer?.price||null,buy,restore,refresh:()=>refresh(false)}}>{children}</Context.Provider>;
}

export function GooglePlayElitePanel({hasAccountElite,onAccessChanged}: {hasAccountElite:boolean;onAccessChanged?:()=>void}) {
  const billing=useContext(Context);
  const checked=billing?.status?.checked_at;
  const notified=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(checked&&notified.current!==checked&&billing?.status?.verified){notified.current=checked;onAccessChanged?.();}
  },[checked,billing?.status?.verified,onAccessChanged]);
  if (!billing) return null;
  const {status,busy,connected,price,signedIn,message}=billing;
  const available=status?.configured===true;
  const canBuy=available&&status?.checkout_allowed===true&&!hasAccountElite&&connected&&!!price&&!busy;
  const manage=()=>void Linking.openURL(GOOGLE_PLAY_MANAGE_URL).catch(()=>undefined);
  return <View style={styles.panel}>
    <Text style={styles.heading}>Pack One Elite</Text>
    <Text style={styles.body}>Choose one set or combine several for unlimited practice. Play unlimited Powered Cube. Browse without display ads.</Text>
    {busy?<ActivityIndicator accessibilityLabel="Checking subscription"/>:null}
    {status?.subscription.active?<Text style={styles.body}>Elite is active through Google Play.</Text>:
      hasAccountElite?<Text style={styles.body}>You already have Elite. No need to subscribe again.</Text>:null}
    {status?.subscription.status==='pending'?<Text style={styles.body}>Your payment is pending.</Text>:null}
    {signedIn&&!available?<Text style={styles.body}>Subscriptions are temporarily unavailable.</Text>:null}
    {!signedIn?<Pressable accessibilityRole="button" style={styles.button} onPress={()=>router.push('/account')}><Text style={styles.buttonText}>Sign in to manage membership</Text></Pressable>:null}
    {canBuy?<Pressable accessibilityRole="button" style={styles.button} onPress={()=>void billing.buy()}>
      <Text style={styles.buttonText}>Subscribe with Google Play — {price} per month</Text>
    </Pressable>:null}
    {available?<Pressable accessibilityRole="button" disabled={!connected} style={[styles.button,!connected&&styles.disabled]} onPress={()=>void billing.restore()}>
      <Text style={styles.buttonText}>Restore purchases</Text>
    </Pressable>:null}
    {available||status?.subscription.linked?<Pressable accessibilityRole="link" style={styles.button} onPress={manage}>
      <Text style={styles.buttonText}>Manage Google Play subscription</Text>
    </Pressable>:null}
    <Pressable accessibilityRole="button" disabled={busy} style={[styles.button,busy&&styles.disabled]} onPress={()=>void billing.refresh()}>
      <Text style={styles.buttonText}>Check subscription status</Text>
    </Pressable>
    {message?<Text accessibilityRole="alert" style={styles.body}>{message}</Text>:null}
    <Text style={styles.help}>Google Play shows the price and billing period before purchase. Your subscription renews automatically unless canceled through Google Play.</Text>
    <View style={styles.linkRow}>
      <Pressable accessibilityRole="link" onPress={()=>router.push('/terms')}><Text style={styles.link}>Terms</Text></Pressable>
      <Pressable accessibilityRole="link" onPress={()=>router.push('/privacy')}><Text style={styles.link}>Privacy</Text></Pressable>
    </View>
  </View>;
}
const styles=themedStyles(StyleSheet.create({
  panel:{padding:spacing.md,gap:spacing.md,borderWidth:1,borderColor:colors.line,backgroundColor:colors.surface},
  heading:{color:colors.ink,fontSize:20,lineHeight:26,fontWeight:'800'},body:{color:colors.ink,fontSize:15,lineHeight:23},
  help:{color:colors.muted,fontSize:13,lineHeight:20},button:{minHeight:48,padding:spacing.md,borderWidth:1,borderColor:colors.accent,justifyContent:'center',alignItems:'center'},
  buttonText:{color:colors.accentDark,fontSize:15,fontWeight:'800',textAlign:'center'},disabled:{opacity:0.5},
  linkRow:{flexDirection:'row',gap:spacing.lg},link:{color:colors.accentDark,fontSize:13,fontWeight:'800',textDecorationLine:'underline'},
}));
