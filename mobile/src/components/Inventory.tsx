import { useCallback, useRef } from 'react';
import { AppState, Dimensions, Platform, type View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { readSession, subscribeSession } from '@/src/storage/session';
import { observeInventory } from '@/src/api/sponsorships';
import { config } from '@/src/config';

// A transient correlation value, never an account identifier or credential.
function visitId() {
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g,()=>Math.floor(Math.random()*16).toString(16));
}
export function useInventoryAnchors() {
  const nodes=useRef<Record<string, View|null>>({});
  return {nodes, anchor:(slot:string)=>(node:View|null)=>{nodes.current[slot]=node;}};
}
type InventoryProps={surface:string;nodes:ReturnType<typeof useInventoryAnchors>['nodes']};
export function Inventory(props:InventoryProps) {
  if(config.screenshots.fixtures || (Platform?.OS!=='ios' && Platform?.OS!=='android'))return null;
  return <NativeInventory {...props}/>;
}
function NativeInventory({surface,nodes}:InventoryProps) {
  useFocusEffect(useCallback(()=>{
    const visit=visitId(),seen=new Set<string>(),since=new Map<string,number>();
    let live=true,started=false,busy=false;
    let identity: Awaited<ReturnType<typeof readSession>>=null;
    const sample=async()=>{
      if(!live||busy||AppState.currentState!=='active')return;
      busy=true;
      try {
        const session=identity??await readSession();
        if(!session||!live)return;
        if(!started){identity=session;started=true;void observeInventory(session,surface,visit,[]).catch(()=>{});}
        const {height,width}=Dimensions.get('window');
        const batch:string[]=[];
        await Promise.all(Object.entries(nodes.current).map(([slot,node])=>{
          if(!node||seen.has(slot))return;
          return new Promise<void>(resolve=>node.measureInWindow((x,y,w,h)=>{
            const area=Math.max(0,Math.min(width,x+w)-Math.max(0,x))*Math.max(0,Math.min(height,y+h)-Math.max(0,y));
            const now=Date.now();
            if(!live||AppState.currentState!=='active'||!(w*h>0&&area>=w*h/2))since.delete(slot);
            else if(!since.has(slot))since.set(slot,now);
            else if(now-since.get(slot)!>=1000){batch.push(slot);seen.add(slot);}
            resolve();
          }));
        }));
        if(live&&batch.length&&AppState.currentState==='active')void observeInventory(session,surface,visit,batch).catch(()=>{});
      }finally{busy=false;}
    };
    const poll=()=>{if(!started||Object.keys(nodes.current).some(k=>nodes.current[k]&&!seen.has(k)))void sample().catch(()=>{});};
    const timer=setInterval(poll,350);
    const expiry=setTimeout(()=>clearInterval(timer),120000);
    // Measurement should never keep a non-interactive runtime alive.
    (timer as unknown as {unref?:()=>void}).unref?.();
    (expiry as unknown as {unref?:()=>void}).unref?.();
    const reset=()=>{live=false;clearInterval(timer);clearTimeout(expiry);};
    const unsubscribe=subscribeSession(next=>{
      if(identity&&(identity.playerToken!==next?.playerToken||identity.accountToken!==next?.accountToken))reset();
    });
    const listener=AppState.addEventListener('change',()=>since.clear());
    return ()=>{reset();unsubscribe();listener.remove();};
  },[surface,nodes]));
  return null;
}
