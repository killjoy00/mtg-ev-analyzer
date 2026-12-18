import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Pinned to the exact, already-rendered Dec. 18 clip used for the unscheduled pilot.
export const pilotDigest = 'f8a7346a9abe56f4fe7ca0b87496fa77728501534c76b5dac478fbf303e6df10';
const sha = value => createHash('sha256').update(value).digest('hex');
const channelFingerprint = '148e5583e504085416084f57a4ead48ba6850c7acaef44b3ff33940d37ea1746';
export const caption = 'Two votes separated the top two. You’re one pick into Star Trek Draft. What are you taking? Play eight picks free at PackOne.pro. Card images via Scryfall. #MTG #MTGDraft';
const postFields = 'status text channelId assets { id type } metadata { __typename ... on TiktokPostMetadata { isAiGenerated isBrandOrganic isBrandedContent } }';
class SafeFailure extends Error {}
const assert = (condition, description) => { if (!condition) throw new SafeFailure(description); };
function verifyDraft(post, id, assetId) {
  assert(post?.status === 'draft' && post.text === caption && post.channelId === id, 'Buffer did not confirm the expected unscheduled draft');
  const [asset] = post.assets ?? [];
  assert(post.assets.length === 1 && asset?.id && asset.type === 'video' && (!assetId || asset.id === assetId), 'Buffer did not confirm the expected draft video');
  const meta = post.metadata;
  assert(meta?.__typename === 'TiktokPostMetadata' && meta.isAiGenerated === true && meta.isBrandOrganic === true && meta.isBrandedContent === false, 'Buffer did not confirm both TikTok disclosures');
}

export async function draftPilot(video, token, { network = fetch, expectedDigest = pilotDigest } = {}) {
  assert(typeof token === 'string' && token.trim(), 'BUFFER_API_KEY is not available to this workflow');
  assert(sha(video) === expectedDigest, 'Pilot MP4 integrity check failed');
  let phase = 'account lookup';
  try {
    const auth = { Authorization: 'Bearer ' + token };
    async function graph(query, variables = {}) {
      const r = await network('https://api.buffer.com', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
        headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
      });
      assert(r.ok, 'Buffer returned HTTP ' + r.status);
      const body = await r.json();
      assert(!body.errors?.length && body.data, 'Buffer returned a GraphQL error');
      return body.data;
    }
    const { account } = await graph('query PilotAccount { account { organizations { id } } }');
    const matched = [];
    phase = 'TikTok channel verification';
    for (const { id: organizationId } of account.organizations) {
      const { channels } = await graph('query PilotChannels($input: ChannelsInput!) { channels(input: $input) { id name service isDisconnected isLocked } }', { input: { organizationId } });
      for (const c of channels)
        if (c.service === 'tiktok' && sha(c.name.trim().toLowerCase().replace(/^@/, '')) === channelFingerprint)
          matched.push({ ...c, organizationId });
    }
    assert(matched.length === 1 && !matched[0].isDisconnected && !matched[0].isLocked, 'Expected exactly one active Pack One TikTok channel');
    const { id, organizationId } = matched[0];
    phase = 'duplicate check';
    let after = null;
    for (let page = 0; ; page++) {
      assert(page < 20, 'Duplicate scan incomplete; no draft created');
      const { posts } = await graph('query PilotPosts($input: PostsInput!, $after: String) { posts(input: $input, first: 50, after: $after) { pageInfo { hasNextPage endCursor } edges { node { ' + postFields + ' } } } }', {
        input: { organizationId, filter: { status: ['draft','needs_approval','scheduled','sending','sent','error'], channelIds: [id] } }, after,
      });
      const same = posts.edges.filter(({node}) => node.text === caption);
      if (same.length) {
        assert(same.length === 1, 'Multiple matching pilot posts; no new draft created');
        verifyDraft(same[0].node, id);
        return 'Existing unpublished pilot draft verified; no duplicate created.';
      }
      if (!posts.pageInfo.hasNextPage) break;
      assert(posts.pageInfo.endCursor && posts.pageInfo.endCursor !== after, 'Duplicate scan did not advance');
      after = posts.pageInfo.endCursor;
    }
    phase = 'video upload';
    const b64 = str => Buffer.from(str).toString('base64');
    const upload = await network('https://uploads.buffer.com/uploads', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(65000),
      headers: { ...auth, 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream',
        'Upload-Length': String(video.length), 'Upload-Metadata': 'filename '+b64('pack-one-tiktok-pilot.mp4')+',organizationId '+b64(organizationId) },
      body: video,
    });
    assert(upload.status === 201, 'Buffer upload returned HTTP ' + upload.status);
    const asset = await upload.json();
    assert(asset.id && asset.type === 'video' && asset.status === 'ready', 'Buffer did not confirm uploaded video readiness');
    phase = 'video readback';
    const { assets } = await graph('query PilotAsset($input: AssetsInput!) { assets(input: $input) { edges { node { id status type mimeType } } } }', { input:{organizationId,ids:[asset.id]} });
    const [readback] = assets.edges.map(edge => edge.node);
    assert(assets.edges.length === 1 && readback.id === asset.id && readback.status === 'ready' && readback.type === 'video' && readback.mimeType === 'video/mp4', 'Uploaded video did not match Buffer readback');
    phase = 'unscheduled draft creation';
    const { createPost } = await graph('mutation PilotDraft($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { ' + postFields + ' } } } }', {
      input: { channelId: id, text: caption, assets: [{ video: { id: asset.id } }], schedulingType: 'automatic',
        mode: 'addToQueue', saveToDraft: true, needsApproval: false, tagIds: [],
        metadata: { tiktok: { isAiGenerated: true, isBrandOrganic: true, isBrandedContent: false } } },
    });
    assert(createPost?.__typename === 'PostActionSuccess', 'Buffer did not accept the draft');
    verifyDraft(createPost.post, id, asset.id);
    return 'Unscheduled TikTok pilot draft verified with video and both disclosures. Nothing published.';
  } catch (err) {
    // Only our own bounded error text is safe for public workflow logs. Do not emit provider bodies, IDs or URLs.
    if (err instanceof SafeFailure) throw new Error(phase + ': ' + err.message);
    throw new Error(phase + ': provider operation failed; inspect provider state before retrying');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await draftPilot(await readFile(process.argv[2]), process.env.BUFFER_API_KEY));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
