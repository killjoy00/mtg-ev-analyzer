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
try {
  await import('./bootstrap.mjs?v=73');
  try {sessionStorage.removeItem(key);} catch { /* Storage is optional. */ }
} catch(error) {
  const moduleFailure=/module|import|export|loading chunk/i.test(String(error?.message));
  if(moduleFailure&&reserveRetry()) {
    location.reload();
  } else if(shell.isConnected) {
    shell.querySelector('p').textContent='Pack One couldn’t load. Check your connection and reload the page.';
    shell.setAttribute('role','alert');
  }
  // Keep the original failure visible to the installed error reporter.
  throw error;
}
