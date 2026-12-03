// Transport is descriptive, never proof of authorization or device identity.
// Browser cookies win on ordinary Draft Run requests in gateway.mjs.
export function classifyPlatformTransport({playerToken,mobileSession,origin,declaredPlatform}={}) {
  if(playerToken)return 'web';
  if(!mobileSession||origin)return 'unknown';
  return declaredPlatform==='ios'||declaredPlatform==='android'?declaredPlatform:'native_unknown';
}
