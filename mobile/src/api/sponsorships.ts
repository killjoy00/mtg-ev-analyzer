import { Platform } from 'react-native';
import { config } from '@/src/config';
import { requestJson } from '@/src/api/client';
import { readSession, type MobileSession } from '@/src/storage/session';
export type SponsorCreative = {
  campaign_id: string; view_id: string; placement: string; expires_at: string;
  sponsor: string; disclosure: string; message: string; cta: string; destination: string; logo_path: string;
};
export type SponsorCreatives = Record<string, SponsorCreative>;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function sponsorSessionMatches(a: MobileSession | null, b: MobileSession) {
  return a?.playerToken === b.playerToken && a?.accountToken === b.accountToken && a?.accountUser?.id === b.accountUser?.id;
}
export function validSponsor(value: unknown, slot: string, now = Date.now()): value is SponsorCreative {
  if (!value || typeof value !== 'object') return false;
  const c = value as SponsorCreative;
  if (c.placement !== slot || !/^(home_banner|(format_home|daily_result):(mixed|powered-cube|latest))$/.test(slot)
    || !UUID.test(c.campaign_id) || !UUID.test(c.view_id)) return false;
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
  if (!UUID.test(creative.campaign_id) || !/^(home_banner|(format_home|daily_result):(mixed|powered-cube|latest))$/.test(creative.placement)) return null;
  return 'mailto:admin@packone.pro?subject='+encodeURIComponent('Report a Pack One sponsorship')+'&body='+encodeURIComponent('Campaign: '+creative.campaign_id+'\nPlacement: '+creative.placement+'\n\nWhat is inappropriate or concerning?\n');
}
export function sponsorExplanation(slot: string) {
  const format: Record<string, string> = {mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'};
  const name = format[slot.split(':')[1] || ''];
  return (name ? 'This sponsor booked the '+name+' Daily placement.' : 'This sponsor booked the Daily home placement.')+' Pack One selects direct sponsorships by placement, campaign dates and ad-free membership eligibility, not your picks or activity on other companies’ sites.';
}
const platform = () => Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;
export async function loadSponsors(session: MobileSession, scope: 'home' | 'result', runId?: string): Promise<SponsorCreatives> {
  if (!config.sponsorshipsEnabled || !platform() || (scope === 'result' && !UUID.test(runId || ''))) return {};
  if (!sponsorSessionMatches(await readSession(), session)) return {};
  const response = await requestJson<{ enabled: boolean; creatives: SponsorCreatives }>('/draft/v1/sponsorships?surface='+scope+(scope==='result'?'&run_id='+encodeURIComponent(runId!):''), {
    mobileSessionToken: session.playerToken, mobileAccountToken: session.accountToken, sponsorPlatform: platform(), timeoutMs: 8000, credentials: 'omit',
  });
  if (!response?.enabled || !response.creatives || !sponsorSessionMatches(await readSession(), session)) return {};
  return Object.fromEntries(Object.entries(response.creatives).filter(([slot, creative]) => validSponsor(creative, slot)));
}
export async function recordSponsor(session: MobileSession, creative: SponsorCreative, kind: 'rendered' | 'viewable' | 'click') {
  if (!config.sponsorshipsEnabled || !platform() || !validSponsor(creative, creative.placement) || !sponsorSessionMatches(await readSession(), session)) return;
  await requestJson('/draft/v1/sponsorships/event', { method: 'POST', body: { view_id: creative.view_id, kind }, mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken, sponsorPlatform: platform(), timeoutMs: 8000, credentials: 'omit' });
}
