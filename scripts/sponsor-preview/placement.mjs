import {onAppRender} from '/render-lifecycle.mjs';
import {sponsorName, assets, placements} from '/__sponsor-preview/config.mjs';

const homeSlot = document.querySelector('[data-ad-slot="home"]');

function element(tag, className, label) {
  const node = document.createElement(tag);
  node.className = className;
  if (label) node.textContent = label;
  return node;
}

function marks(kind) {
  const light = assets['light' + kind], dark = assets['dark' + kind];
  if (!light) return [];
  const imageClass = 'sponsor-preview-' + (kind === 'Logo' ? 'wordmark' : 'icon');
  return [['light', light], ['dark', dark || light]].map(([theme, src]) => {
    const image = element('img', imageClass + ' ' + imageClass + '-' + theme);
    if (theme === 'dark' && !dark) image.classList.add('sponsor-preview-mark-fallback');
    image.src = src;
    image.alt = '';
    return image;
  });
}

function attribution(surface) {
  const credit = element('span', 'sponsor-preview-attribution');
  credit.setAttribute('role', 'img');
  credit.setAttribute('aria-label', (surface === 'home' ? 'All three Dailies' : 'Daily leaderboards') + ' presented by ' + sponsorName);
  const label = element('span', '', 'Presented by');
  if (surface === 'home') {
    credit.append(label, ...marks('Logo'));
  } else {
    credit.classList.add('sponsor-preview-board-attribution');
    const copy = element('span', 'sponsor-preview-board-sponsor-copy');
    copy.append(label, element('strong', '', sponsorName));
    credit.append(...marks('Icon'), copy);
  }
  return credit;
}

function collapsedInfo(details) {
  details.className = 'sponsor-preview-info';
  const symbol = element('span', '', 'i');
  symbol.setAttribute('aria-hidden', 'true');
  details.querySelector('summary').replaceChildren(symbol);
  const panel = element('div', 'sponsor-preview-info-panel');
  panel.append(...[...details.children].slice(1));
  details.append(panel);
  return details;
}

function updateHome() {
  const mount = homeSlot.querySelector('.direct-sponsor');
  if (mount) {
    const cta = mount.querySelector('.direct-sponsor-cta');
    const details = collapsedInfo(mount.querySelector('details'));
    cta.className = 'sponsor-preview-banner-link';
    cta.setAttribute('aria-label', 'Shop ' + sponsorName + ' (paid sponsorship)');
    const picture = document.createElement('picture');
    const source = document.createElement('source'), image = document.createElement('img');
    source.media = '(max-width: 600px)';
    source.srcset = assets.mobileBanner;
    image.src = assets.desktopBanner;
    image.alt = '';
    picture.append(source, image);
    cta.replaceChildren(picture);
    mount.className = 'sponsor-preview-banner';
    mount.replaceChildren(cta, details);
    homeSlot.classList.add('sponsor-preview-banner-slot');
  }

  const home = document.querySelector('[data-daily-home][data-home-state="ready"]');
  const datebar = home?.querySelector('.daily-home-heading > .daily-home-datebar');
  const date = datebar?.querySelector('time')||home?.querySelector('.daily-home-heading > time');
  if (!date || !homeSlot.querySelector('.sponsor-preview-banner')) return;
  const progress = home.querySelector('.daily-home-progress-line, .daily-home-status');
  const header = element('div', 'sponsor-preview-datebar');
  (datebar||date).replaceWith(header);
  header.append(date, attribution('home'));
  if (progress) header.append(progress);
}

function updateResult() {
  const card = document.querySelector('.sponsor-result .direct-sponsor');
  if (!card) return;
  const label = card.querySelector('.direct-sponsor-disclosure');
  const cta = card.querySelector('.direct-sponsor-cta');
  const details = collapsedInfo(card.querySelector('details'));
  const logo = document.createElement('div');
  logo.append(...marks('Logo'));
  cta.textContent = 'Visit ' + sponsorName + ' →';
  cta.className = 'sponsor-preview-result-link';
  card.className = 'sponsor-preview-result';
  card.replaceChildren(logo, label, cta, details);
}

function updateBoard() {
  const title = document.querySelector('.run-board > h1');
  if (!title) return;
  const heading = element('div', 'sponsor-preview-board-heading');
  title.replaceWith(heading);
  heading.append(title, attribution('leaderboards'));
}

if (placements.includes('home') && homeSlot) new MutationObserver(updateHome).observe(homeSlot, {childList:true});
onAppRender(() => {
  if (placements.includes('home') && homeSlot) updateHome();
  if (placements.includes('results')) updateResult();
  if (placements.includes('leaderboards')) updateBoard();
});
