import {guardIngress} from './ingress-auth.mjs';

// The public platform enum stays four-valued. A separate native-transport bit
// distinguishes unknown OS in older native clients from unattributed traffic.
export function storedAttribution(platform,nativeTransport) {
  if(platform==='web')return {platform:'web',nativeTransport:false};
  const native=nativeTransport===true||nativeTransport==='t';
  if(native&&(platform==='ios'||platform==='android'))return {platform,nativeTransport:true};
  return {platform:'unknown',nativeTransport:native};
}

export function requestAttribution(request,env=process.env) {
  // A direct-origin request in an unguarded test/legacy environment must never
  // be able to self-declare trusted platform metadata.
  if(env.PACK1_REQUIRE_INGRESS!=='1'||guardIngress(request,env))return storedAttribution('unknown',false);
  const value=request.headers.get('x-pack1-attribution-platform');
  if(value==='native_unknown')return storedAttribution('unknown',true);
  return storedAttribution(value,value==='ios'||value==='android');
}
