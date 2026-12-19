import { Platform } from 'react-native';
import { config } from '@/src/config';
import { requestJson } from '@/src/api/client';
import { readSession, type MobileSession } from '@/src/storage/session';
export type SponsorPresentation = {
  variant: 'presenting-v1';
  desktop_banner_path: string;
  mobile_banner_path: string;
  dark_logo_path?: string;
  leaderboard_logo_path?: string;
  leaderboard_dark_logo_path?: string;
};
export type SponsorCreative = {
  campaign_id: string; view_id: string; placement: string; expires_at: string;
  sponsor: string; disclosure: string; message: string; cta: string; destination: string; logo_path: string; presentation?: SponsorPresentation;
};
export type SponsorCreatives = Record<string, SponsorCreative>;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SLOT=/^(home_banner|presenting_home|leaderboard|(format_home|daily_result):(mixed|powered-cube|latest))$/;
const ART=/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)$/;
function validPresentation(value: unknown): value is SponsorPresentation {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const p=value as SponsorPresentation;
  return p.variant==='presenting-v1'&&ART.test(p.desktop_banner_path)&&ART.test(p.mobile_banner_path)
    &&['dark_logo_path','leaderboard_logo_path','leaderboard_dark_logo_path'].every(k=>{
      const path=p[k as keyof SponsorPresentation];return path===undefined||(typeof path==='string'&&ART.test(path));
    });
}
export function presentingHome(creatives: SponsorCreatives) {
  const header=creatives.presenting_home,banner=creatives.home_banner;
  return header?.presentation&&banner?.presentation&&header.campaign_id===banner.campaign_id
    &&header.sponsor===banner.sponsor&&header.expires_at===banner.expires_at
    &&header.presentation.mobile_banner_path===banner.presentation.mobile_banner_path
    &&header.presentation.desktop_banner_path===banner.presentation.desktop_banner_path?header:undefined;
}
export function sponsorSessionMatches(a: MobileSession | null, b: MobileSession) {
  return a?.playerToken === b.playerToken && a?.accountToken === b.accountToken && a?.accountUser?.id === b.accountUser?.id;
}
export function validSponsor(value: unknown, slot: string, now = Date.now()): value is SponsorCreative {
  if (!value || typeof value !== 'object') return false;
  const c = value as SponsorCreative;
  if (c.placement !== slot || !SLOT.test(slot)
    || !UUID.test(c.campaign_id) || !UUID.test(c.view_id)) return false;
  if ((c.presentation!==undefined&&!validPresentation(c.presentation))||((slot==='presenting_home'||slot==='leaderboard')&&!c.presentation)) return false;
  const expires = Date.parse(c.expires_at);
  if (!Number.isFinite(expires) || expires <= now || expires > now + 310000) return false;
  if (typeof c.sponsor !== 'string' || !c.sponsor || c.sponsor.length > 80
    || typeof c.disclosure !== 'string' || !c.disclosure || c.disclosure.length > 180
    || typeof c.message !== 'string' || c.message.length > 140
    || typeof c.cta !== 'string' || !c.cta || c.cta.length > 40) return false;
  if (typeof c.logo_path !== 'string' || c.logo_path.length > 65536
    || !/^(\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)|data:image\/png;base64,[A-Za-z0-9+/]+={0,2})$/.test(c.logo_path)) return false;
  try { const u = new URL(c.destination); return u.protocol === 'https:' && !u.username && !u.password && !u.port; } catch { return false; }
}
// Match the web's player-initiated support route. No player identity, view
// token, personal details, or raw destination URL are included in this draft.
export function sponsorReportUrl(creative: Pick<SponsorCreative, 'campaign_id' | 'placement'>): string | null {
  if (!UUID.test(creative.campaign_id) || !SLOT.test(creative.placement)) return null;
  return 'mailto:admin@packone.pro?subject='+encodeURIComponent('Report a Pack One sponsorship')+'&body='+encodeURIComponent('Campaign: '+creative.campaign_id+'\nPlacement: '+creative.placement+'\n\nWhat is inappropriate or concerning?\n');
}
export function sponsorExplanation(slot: string) {
  const format: Record<string, string> = {mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'};
  const name = format[slot.split(':')[1] || ''];
  return (slot==='leaderboard'?'This sponsor booked leaderboard attribution.':slot==='presenting_home'?'This sponsor booked all three Dailies.':name ? 'This sponsor booked the '+name+' Daily placement.' : 'This sponsor booked the Daily home placement.')+' Pack One selects direct sponsorships by placement, campaign dates and ad-free membership eligibility, not your picks or activity on other companies’ sites.';
}
const platform = () => Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;
// A transient correlation value, never an account identifier or credential.
export function createVisitId(): string {
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}
type DeliveryVisit = { visit: string; at: number; session: MobileSession; ok: Promise<boolean> };
const recentDeliveryVisits = new Map<string, DeliveryVisit>();
export function consumeDeliveryVisit(session: MobileSession, surface: string, now = Date.now()): { visit: string; ok: Promise<boolean> } | null {
  const entry = recentDeliveryVisits.get(surface);
  if (!entry) return null;
  recentDeliveryVisits.delete(surface);
  if (now - entry.at > 5000 || !sponsorSessionMatches(entry.session, session)) return null;
  return { visit: entry.visit, ok: entry.ok };
}
export async function loadSponsors(session: MobileSession, scope: 'home' | 'result' | 'leaderboard', runId?: string): Promise<SponsorCreatives> {
  if (!config.sponsorshipsEnabled || !platform() || (scope === 'result' && !UUID.test(runId || ''))) return {};
  if (!sponsorSessionMatches(await readSession(), session)) return {};
  const surface = scope === 'result' ? 'result:' + runId : scope;
  const visit = createVisitId();
  const pending = requestJson<{ enabled: boolean; creatives: SponsorCreatives }>(
    '/draft/v1/sponsorships?surface='+scope+'&layout=presenting-v1'+(scope==='result'?'&run_id='+encodeURIComponent(runId!):'')+'&visit='+visit,
    { mobileSessionToken: session.playerToken, mobileAccountToken: session.accountToken, sponsorPlatform: platform(), timeoutMs: 8000, credentials: 'omit' },
  );
  recentDeliveryVisits.set(surface, { visit, at: Date.now(), session, ok: pending.then(r => r?.enabled === true).catch(() => false) });
  const response = await pending;
  if (!response?.enabled || !response.creatives || !sponsorSessionMatches(await readSession(), session)) return {};
  const creatives: SponsorCreatives = Object.fromEntries(Object.entries(response.creatives).filter(([slot, creative]) =>
    validSponsor(creative, slot) && (scope==='home' ? slot==='home_banner'||slot==='presenting_home'||slot.startsWith('format_home:')
      : scope==='leaderboard'?slot==='leaderboard':slot.startsWith('daily_result:'))));
  if(scope==='home'&&!presentingHome(creatives)){
    delete creatives.presenting_home;
    if(creatives.home_banner) delete creatives.home_banner.presentation;
  }
  return creatives;
}
export async function recordSponsor(session: MobileSession, creative: SponsorCreative, kind: 'rendered' | 'viewable' | 'click') {
  if (!config.sponsorshipsEnabled || !platform() || !validSponsor(creative, creative.placement) || !sponsorSessionMatches(await readSession(), session)) return;
  await requestJson('/draft/v1/sponsorships/event', { method: 'POST', body: { view_id: creative.view_id, kind }, mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken, sponsorPlatform: platform(), timeoutMs: 8000, credentials: 'omit' });
}

// No creative response is consumed on this path.
export async function observeInventory(session: MobileSession, surface: string, visit: string, visible: string[]) {
  if (!platform() || config.screenshots.fixtures || !sponsorSessionMatches(await readSession(),session)) return;
  const [scope, run] = surface.split(':');
  const path = '/draft/v1/sponsorships?layout=presenting-v1&surface='+scope+'&observe='+visit+
    (run?'&run_id='+encodeURIComponent(run):'')+(visible.length?'&visible='+encodeURIComponent(visible.join(',')):'');
  await requestJson(path, {mobileSessionToken:session.playerToken,mobileAccountToken:session.accountToken,
    sponsorPlatform:platform(), timeoutMs:8000,credentials:'omit'});
}
