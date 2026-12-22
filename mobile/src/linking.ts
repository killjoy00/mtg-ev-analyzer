const PACKONE_HOSTS = new Set(['packone.pro', 'www.packone.pro']);
const NATIVE_SCHEME = 'packone:';
const NATIVE_PATHS = new Set([
  '/',
  '/account',
  '/career',
  '/creator-run',
  '/learn',
  '/about',
  '/support',
  '/privacy',
  '/terms',
  '/sign-in',
  '/resume-shared-run',
  '/draft-run',
  '/shared-run',
  '/how-to',
  '/leaderboard',
  '/method',
  '/practice',
  '/profile',
  '/historical-challenge',
  '/scoring',
  '/sets',
  '/set-archive',
]);

function environmentFromSet(value: string | null) {
  if (value === 'powered-cube' || value === 'latest') return value;
  return 'mixed';
}

function directArticlePath(pathname: string) {
  const normalized = pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
  if (normalized === '/how-it-works') return '/how-to';
  if (normalized === '/methodology') return '/method';
  if (normalized === '/about') return '/about';
  if (normalized === '/help') return '/about';
  if (normalized === '/contact') return '/support';
  if (normalized === '/privacy') return '/privacy';
  if (normalized === '/terms') return '/terms';
  if (normalized === '/scoring') return '/scoring';
  if (normalized === '/sets') return '/sets';
  const archive = normalized.match(/^\/sets\/(msh|ecl|tmt|sos)$/);
  if (archive) return `/set-archive?setId=${archive[1]}`;
  return null;
}

function nativeDirectPath(pathname: string) {
  const normalized = pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
  return NATIVE_PATHS.has(normalized) ? normalized : null;
}

function parseIncomingPath(path: string) {
  if (path.startsWith('/')) {
    const url = new URL(path, 'https://packone.pro');
    if (!PACKONE_HOSTS.has(url.hostname)) return null;
    return { pathname: url.pathname, searchParams: url.searchParams, search: url.search };
  }

  const url = new URL(path);
  if (url.protocol === NATIVE_SCHEME) {
    const hostPath = url.hostname ? `/${url.hostname}` : '';
    return {
      pathname: `${hostPath}${url.pathname || ''}` || '/',
      searchParams: url.searchParams,
      search: url.search,
    };
  }

  if ((url.protocol === 'https:' || url.protocol === 'http:') && PACKONE_HOSTS.has(url.hostname)) {
    return { pathname: url.pathname, searchParams: url.searchParams, search: url.search };
  }

  return null;
}

function safeNativeSearch(pathname: string, searchParams: URLSearchParams) {
  if (pathname === '/account') {
    const next = new URLSearchParams();
    const returnTo = searchParams.get('returnTo');
    if (returnTo === 'practice' || returnTo === 'shared-recovery') next.set('returnTo', returnTo);
    const shared = searchParams.get('shared');
    if (returnTo === 'shared' && shared && /^[a-f0-9]{24}$/.test(shared)) {
      next.set('returnTo', 'shared'); next.set('shared', shared);
    }
    const creator = searchParams.get('creator');
    if (returnTo === 'creator' && creator && /^(?:[a-f0-9-]{36}|[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/.test(creator)) {
      next.set('returnTo', 'creator'); next.set('creator', creator);
    }
    const environment = environmentFromSet(searchParams.get('environment'));
    if (searchParams.has('environment')) next.set('environment', environment);
    return next.size ? `?${next.toString()}` : '';
  }

  if (pathname === '/draft-run') {
    if (searchParams.get('environment') === 'flashback' && !searchParams.has('mode')) return '?environment=flashback';
    const next = new URLSearchParams();
    const environment = environmentFromSet(searchParams.get('environment'));
    next.set('environment', environment);
    if (searchParams.get('mode') === 'practice') next.set('mode', 'practice');
    else if (searchParams.get('ref') === 'result_share') {
      next.set('ref', 'result_share');
      const day = searchParams.get('d');
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) next.set('d', day);
    }
    const rawSets = searchParams.get('setIds');
    if (rawSets) {
      const safeSets = [...new Set(
        rawSets.split(',').map((value) => value.trim().toLowerCase()).filter((value) => /^[-a-z0-9]{2,40}$/.test(value)),
      )].sort();
      if (safeSets.length) next.set('setIds', safeSets.join(','));
    }
    return `?${next.toString()}`;
  }

  if (pathname === '/shared-run') {
    const shared = searchParams.get('shared');
    return shared && /^[a-f0-9]{24}$/.test(shared) ? `?shared=${shared}` : '';
  }

  if (pathname === '/creator-run') {
    const creator = searchParams.get('creator');
    return creator && /^(?:[a-f0-9-]{36}|[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/.test(creator)
      ? `?creator=${creator}`
      : '';
  }

  if (pathname === '/profile') {
    const key = searchParams.get('key');
    return key && /^[a-f0-9]{16}$/.test(key) ? `?key=${key}` : '';
  }

  if (pathname === '/set-archive') {
    const setId = searchParams.get('setId')?.toLowerCase();
    return setId && ['msh', 'ecl', 'tmt', 'sos'].includes(setId) ? `?setId=${setId}` : '';
  }

  if (pathname === '/historical-challenge') {
    const challenge = searchParams.get('challenge');
    return challenge && /^[a-f0-9]{12}$/.test(challenge) ? `?challenge=${challenge}` : '';
  }

  if (pathname === '/leaderboard') {
    if (searchParams.get('environment') === 'flashback') return '?environment=flashback&period=flashback';
    const next = new URLSearchParams();
    next.set('environment', environmentFromSet(searchParams.get('environment')));
    const requestedPeriod = searchParams.get('period');
    const canonicalPeriod = requestedPeriod === 'month' ? 'season' : requestedPeriod;
    next.set('period', ['daily', 'week', 'season', 'all'].includes(canonicalPeriod || '') ? canonicalPeriod! : 'daily');
    return `?${next.toString()}`;
  }

  // Never carry arbitrary query parameters onto native screens. In particular,
  // OAuth handoff material belongs to AuthSession, not router state.
  return '';
}

export function rewriteIncomingPath(path: string) {
  try {
    const parsed = parseIncomingPath(path);
    if (!parsed) return '/';

    const { pathname, searchParams } = parsed;

    if (pathname === '/open/profile/' || pathname === '/open/profile') {
      const key = searchParams.get('key');
      return key && /^[a-f0-9]{16}$/.test(key) ? `/profile?key=${key}` : '/';
    }
    if (pathname === '/open/shared/' || pathname === '/open/shared') {
      const id = searchParams.get('id');
      return id && /^[a-f0-9]{24}$/.test(id) ? `/shared-run?shared=${id}` : '/';
    }

    const creatorVanity = pathname.replace(/\/+$/, '').match(/^\/creator\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/);
    if (creatorVanity) return `/creator-run?creator=${creatorVanity[1]}`;
    if (pathname === '/open/daily/' || pathname === '/open/daily') {
      return `/draft-run?environment=${environmentFromSet(searchParams.get('environment'))}`;
    }

    // Public Daily-result shares keep their short URLs. The sharer's date is
    // attribution/context only: the server still selects the recipient's current Daily.
    const shortDaily = pathname.match(/^\/d(?:\/(c|l))?\/?$/);
    if (shortDaily) {
      const environment = shortDaily[1] === 'c' ? 'powered-cube' : shortDaily[1] === 'l' ? 'latest' : 'mixed';
      const day = searchParams.get('d');
      return `/draft-run?environment=${environment}&ref=result_share${day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? '&d=' + day : ''}`;
    }

    const article = directArticlePath(pathname);
    if (article) return article;

    const direct = nativeDirectPath(pathname);
    if (direct === '/draft-run' && (searchParams.has('shared') || searchParams.has('challenge'))) {
      const shared = searchParams.get('shared') || searchParams.get('challenge');
      return shared && /^[a-f0-9]{24}$/.test(shared) ? `/shared-run?shared=${shared}` : '/shared-run';
    }
    if (direct && direct !== '/') return `${direct}${safeNativeSearch(direct, searchParams)}`;

    if (pathname !== '/') return '/';

    if (searchParams.get('account') === '1') return '/account';

    const publicProfile = searchParams.get('profile');
    if (publicProfile && /^[a-f0-9]{16}$/.test(publicProfile)) {
      return `/profile?key=${publicProfile}`;
    }

    const legacyChallenge = searchParams.get('challenge');
    if (
      legacyChallenge
      && /^[a-f0-9]{12}$/.test(legacyChallenge)
      && searchParams.get('game') !== 'draft-run'
    ) {
      return `/historical-challenge?challenge=${legacyChallenge}`;
    }

    if (searchParams.get('game') === 'draft-run') {
      const creator = searchParams.get('creator');
      if (creator && /^(?:[a-f0-9-]{36}|[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/.test(creator)) {
        return `/creator-run?creator=${creator}`;
      }
      const environment = environmentFromSet(searchParams.get('set'));
      if (searchParams.has('shared') || searchParams.has('challenge')) {
        const shared = searchParams.get('shared') || searchParams.get('challenge');
        return shared && /^[a-f0-9]{24}$/.test(shared) ? `/shared-run?shared=${shared}` : '/';
      }

      if (searchParams.has('board')) {
        if (searchParams.get('set') === 'flashback') return '/leaderboard?environment=flashback&period=flashback';
        const requestedPeriod = searchParams.get('board');
        const canonicalPeriod = requestedPeriod === 'month' ? 'season' : requestedPeriod;
        const period = ['daily', 'week', 'season', 'all'].includes(canonicalPeriod || '')
          ? canonicalPeriod
          : 'daily';
        return `/leaderboard?environment=${environment}&period=${period}`;
      }

      if (searchParams.get('daily') === '1') {
        if (searchParams.get('set') === 'flashback') return '/draft-run?environment=flashback';
        return `/draft-run?environment=${environment}`;
      }

      if (searchParams.get('custom') === '1') return '/practice';

      if (environment === 'powered-cube') {
        return '/draft-run?mode=practice&environment=powered-cube';
      }

      return '/practice';
    }

    return '/';
  } catch {
    return '/';
  }
}
