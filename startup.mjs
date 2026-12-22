// Keep this entry free of static dependencies. A failed import (including a
// missing named export) is cached for the document's lifetime. Retry once in
// a fresh document, never by running gameplay or account mutations twice.
const key='pack1-startup-retry-v1';
const shell=document.getElementById('startup-status');
const initial=location.href;
const params=new URL(initial).searchParams;
const canRetry=[...params.keys()].every(k=>['game','daily','set','board','run'].includes(k))
  && !location.hash;
function reserveRetry() {
  if(!canRetry||location.href!==initial||!shell.isConnected||!navigator.onLine)return false;
  try {
    if(sessionStorage.getItem(key))return false;
    sessionStorage.setItem(key,'1');
    return true;
  } catch {return false;}
}
function showFailure() {
  shell.querySelector('p').textContent='Pack One couldn’t load. Check your connection and reload the page.';
  shell.setAttribute('role','alert');
}
// An empty or truncated module still "loads" without an error, which left the
// loading screen up indefinitely on December 13, 2026, with nothing reported.
// If the app has not replaced the loading screen by now, say so and report it
// through the normal event pipeline when that pipeline itself still works.
const STARTUP_TIMEOUT_MS=25000;
function watchStartup() {
  setTimeout(()=>{
    if(!shell.isConnected||!navigator.onLine)return;
    showFailure();
    import('./retention-events.mjs').then(({trackEvent,flushEvents})=>{
      trackEvent('client_error',{kind:'startup_timeout',context:'App did not start',type:'startup.mjs',surface:location.pathname||'/'});
      return flushEvents();
    }).catch(()=>{});
  },STARTUP_TIMEOUT_MS);
}
try {
  await import('./bootstrap.mjs?v=78');
  try {sessionStorage.removeItem(key);} catch { /* Storage is optional. */ }
  watchStartup();
} catch(error) {
  const moduleFailure=/module|import|export|loading chunk/i.test(String(error?.message));
  if(moduleFailure&&reserveRetry()) {
    location.reload();
  } else if(shell.isConnected) {
    showFailure();
  }
  // Keep the original failure visible to the installed error reporter.
  throw error;
}
