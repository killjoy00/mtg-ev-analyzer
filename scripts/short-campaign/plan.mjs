import {createHash} from 'node:crypto';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const requireValue = ok => { if (!ok) throw Error('Check the private release plan.'); };
const clean = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !s.includes('\0');
const services = ['youtube','instagram','facebook','discord','tiktok','bluesky'];
const validKey = s => typeof s === 'string' && /^[a-z0-9-]{1,50}$/.test(s);

export function prepare(plan) {
  requireValue(plan?.enabled === false && validKey(plan.campaign) && plan.timezone === 'America/Chicago');
  const clips = new Map(plan.videos.map(v => [v.id,v]));
  requireValue(clips.size > 0 && clips.size === plan.videos.length && clips.size === plan.video_count);
  const rows = [], seen = new Set(), assets = new Map();
  for (const v of clips.values()) {
    requireValue(validKey(v.id) && clean(v.name,150) && Number.isInteger(v.bucket) && v.bucket > 0 && clean(plan.buckets[v.bucket],100));
  }
  for (const p of plan.deliveries) {
    const v = clips.get(p.video_id), ch = p.channel, id = plan.campaign+'-'+p.video_id+'-'+ch;
    requireValue(v && p.key === id && !seen.has(id) && p.bucket === v.bucket && services.includes(ch) && p.status === 'planned');
    requireValue(ch !== 'tiktok' || (v.bucket !== 1 && p.own_brand === true));
    seen.add(id);
    const when = Date.parse(p.proposed_utc);
    requireValue(Number.isFinite(when) && when === Date.parse(p.proposed_local) && p.proposed_utc.endsWith('Z'));
    const local = new Intl.DateTimeFormat('sv-SE',{timeZone:plan.timezone,dateStyle:'short',timeStyle:'medium',hourCycle:'h23'}).format(when);
    requireValue(local === p.proposed_local.slice(0,19).replace('T',' '));
    const variant = ch === 'instagram' ? 'instagram' : ch === 'discord' && v.discord ? 'discord' : 'master';
    const asset = v[variant];
    requireValue(p.media === variant && /^[a-f0-9]{64}$/.test(asset?.sha256) && Number.isSafeInteger(asset.bytes) && asset.bytes > 0 && asset.bytes <= 100*1024**2);
    if (ch === 'discord') requireValue(asset.bytes <= 20*1024**2 && p.mentions?.length === 0 && p.destination === 'dedicated_pack_one_shorts_channel');
    if (ch === 'youtube') requireValue(clean(p.description,5000) && clean(p.title,100));
    if (['bluesky','discord'].includes(ch)) {
      const u = new URL(p.tracked_url);
      requireValue(u.origin === 'https://packone.pro' && !u.username && !u.password && u.searchParams.get('utm_source') === ch &&
        u.searchParams.get('utm_campaign') === plan.campaign+'-b'+v.bucket+'-v'+v.id && (ch === 'discord' ? p.text : p.reply)?.includes(p.tracked_url));
    }
    const caption = ch === 'youtube' ? p.title : ['discord','bluesky'].includes(ch) ? p.text : p.caption;
    requireValue(clean(caption, ch === 'bluesky' ? 300 : ch === 'discord' ? 2000 : 2200));
    requireValue(!assets.has(asset.sha256) || assets.get(asset.sha256) === asset.bytes);
    assets.set(asset.sha256,asset.bytes);
    const row = {delivery:id,clip:v.id,title:v.name,bucket:v.bucket,channel:ch,caption,description:p.description||null,
      tracking:p.tracked_url||null,media_hash:asset.sha256,media_bytes:asset.bytes,due:p.proposed_utc,ai:v.disclosure_review === 'realistic_ai' ? true : null};
    rows.push(row);
    if (ch === 'bluesky') {
      requireValue(clean(p.reply,300));
      rows.push({...row,delivery:id+'-reply',parent:id,channel:'reply',caption:p.reply,media_hash:null,media_bytes:null});
    }
  }
  for (const ch of services) requireValue(rows.filter(r => r.channel === ch).length === (plan.channel_counts[ch]??0));
  requireValue(new Set(rows.map(r => r.clip)).size === clips.size);
  return {name:plan.campaign,buckets:plan.buckets,rows,assets,hash:digest(JSON.stringify(plan))};
}

export const importSql = `WITH campaign AS (
  INSERT INTO public.pack1_short_campaigns(name,manifest_hash,buckets)
  VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING name
), added AS (
  INSERT INTO public.pack1_short_posts(delivery,campaign,clip,title,bucket,channel,caption,description,tracking,media_hash,media_bytes,due,ai,parent)
  SELECT p.delivery,c.name,p.clip,p.title,p.bucket,p.channel,p.caption,p.description,p.tracking,p.media_hash,p.media_bytes,p.due,p.ai,p.parent
  FROM campaign c CROSS JOIN jsonb_to_recordset($4::jsonb) AS p(delivery text,clip text,title text,bucket smallint,channel text,
    caption text,description text,tracking text,media_hash text,media_bytes int,due timestamptz,ai boolean,parent text)
  RETURNING delivery
) SELECT count(*)::int AS added FROM added`;

export async function stage(query, plan) {
  const {name,hash,buckets,rows} = prepare(plan);
  const {rows:[result]} = await query(importSql,[name,hash,JSON.stringify(buckets),JSON.stringify(rows)]);
  if (Number(result?.added) === rows.length) return 'staged';
  const found = (await query('SELECT manifest_hash FROM public.pack1_short_campaigns WHERE name=$1',[name])).rows[0];
  if (found?.manifest_hash === hash) return 'unchanged';
  throw Error('A different plan already uses this campaign name.');
}
