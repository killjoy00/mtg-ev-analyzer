// Frame compositor for pick-v1. The parent process verifies the printings,
// writes numbered local images, and encodes the RGBA stream with FFmpeg.
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const directory = process.argv[2];
const plan = JSON.parse(readFileSync(join(directory, 'plan.json'), 'utf8'));
const timeline = JSON.parse(readFileSync(join(directory, 'timeline.json'), 'utf8'));
const cues = Object.fromEntries(timeline.map((c) => [c.kind, c]));
const three = plan.cards.length === 3;
const accents = ['#a5deff', '#91f1da', '#dfbcff'];
const assets = fileURLToPath(new URL('../../mobile/assets/', import.meta.url));
const mark = await loadImage(join(assets, 'images/header-mark.png'));
for (const [f, name] of [
  ['BarlowCondensed-Bold', 'Headline'],
  ['SourceSans3-Bold', 'Strong'],
]) {
  if (!GlobalFonts.registerFromPath(join(assets, 'fonts', f + '.ttf'), name))
    throw Error('Missing Short font');
}
const W = 1080,
  H = 1920,
  F = 30,
  Pi = Math.PI,
  tau = 2 * Pi;
const cvs = createCanvas(W, H);
let ctx = cvs.getContext('2d');
const white = '#fffdf8',
  gold = '#ffd470',
  ice = accents[0],
  navy = '#051221',
  light = '#e6eff9';
const clamp = (x) => Math.min(1, Math.max(0, x)),
  mix = (a, b, q) => a + (b - a) * q,
  step = (x, a, b) => clamp((x - a) / (b - a)),
  soft = (x) => x * x * (3 - 2 * x),
  ease = (x, a, b) => soft(step(x, a, b)),
  out = (x, a, b) => 1 - (1 - step(x, a, b)) ** 3,
  cos = Math.cos,
  sin = Math.sin;
const color = (s, a) =>
  s +
  Math.round(clamp(a) * 255)
    .toString(16)
    .padStart(2, '0');
let t, frame;
function keep(fn) {
  ctx.save();
  fn();
  ctx.restore();
}
function fade(a, fn) {
  if (a > 0.0001)
    keep(() => {
      ctx.globalAlpha *= clamp(a);
      fn();
    });
}
function rect(x, y, w, h, c, r = 0) {
  ctx.fillStyle = c;
  if (!r) ctx.fillRect(x, y, w, h);
  else {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
}
function poly(pts, c, fill = true) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  if (fill) {
    ctx.fillStyle = c;
    ctx.fill();
  }
}
function line(x, y, u, v, c, w = 2) {
  ctx.strokeStyle = c;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(u, v);
  ctx.stroke();
}
function circle(x, y, r, c) {
  ctx.fillStyle = c;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, tau);
  ctx.fill();
}
function arc(x, y, r, a, b, c, w = 3) {
  ctx.beginPath();
  ctx.strokeStyle = c;
  ctx.lineWidth = w;
  ctx.arc(x, y, r, a, b);
  ctx.stroke();
}
function stops(g, l) {
  l.forEach((v, i) =>
    Array.isArray(v) ? g.addColorStop(v[0], v[1]) : g.addColorStop(i / (l.length - 1), v),
  );
  return g;
}
function grad(x, y, u, v, ...list) {
  return stops(ctx.createLinearGradient(x, y, u, v), list);
}
function glow(x, y, rad, c, a = 1) {
  let g = ctx.createRadialGradient(x, y, 0, x, y, rad);
  stops(g, [
    [0, color(c, a)],
    [0.39, color(c, a * 0.36)],
    [1, color(c, 0)],
  ]);
  rect(x - rad, y - rad, rad * 2, rad * 2, g);
}
function txt(s, x, y, size, c = white, font = 'Strong', align = 'left', max = 1500, tracking = 0) {
  ctx.font = size + 'px "' + font + '"';
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = c;
  if (tracking) ctx.letterSpacing = tracking + 'px';
  let w = ctx.measureText(s).width;
  if (w > max) {
    keep(() => {
      ctx.translate(x, y);
      ctx.scale(max / w, 1);
      ctx.fillText(s, 0, 0);
    });
  } else ctx.fillText(s, x, y);
  if (tracking) ctx.letterSpacing = '0px';
}
function shade(c, r, x, y) {
  ctx.shadowColor = c;
  ctx.shadowBlur = r;
  ctx.shadowOffsetX = x;
  ctx.shadowOffsetY = y;
}
function tag(s, x, y, c = ice, w = 73, h = 59) {
  poly(
    [
      [x + 10, y],
      [x + w, y],
      [x + w - 10, y + h],
      [x, y + h],
    ],
    c,
  );
  txt(s, x + w * 0.51, y + 0.79 * h, Math.round(0.85 * h), navy, 'Headline', 'center');
}
function spark(x, y, k, alpha = 0.8, col = white) {
  fade(alpha, () => {
    glow(x, y, 75 * k, col, 0.64);
    poly(
      [
        [x - 140 * k, y],
        [x - 6 * k, y - 3 * k],
        [x, y - 33 * k],
        [x + 6 * k, y - 3 * k],
        [x + 140 * k, y],
        [x + 6 * k, y + 3 * k],
        [x, y + 33 * k],
        [x - 6 * k, y + 3 * k],
      ],
      col,
    );
    circle(x, y, 4 * k, white);
  });
}
let state = 287411;
const rand = () => {
  state = (state * 16807) % 2147483647;
  return state / 2147483647;
};
const stars = Array.from({ length: 300 }, () => [rand(), rand(), rand(), rand(), rand()]);
function sky(amount = 1) {
  fade(amount, () => {
    for (let [x0, y0, r, v, b] of stars) {
      let x = x0 * W + sin(t * 0.42 + b * 9) * 7,
        y = ((y0 - t * 0.004 * (1 + v * 2) + 1) % 1) * H;
      let a = 0.22 + 0.59 * soft(0.5 + 0.5 * sin(2.05 * t + b * 13));
      circle(x, y, 0.55 + r * r * 1.65, color(r > 0.8 ? white : ice, a));
    }
  });
}
function nameplate(open = false) {
  keep(() => {
    ctx.translate(62, 101);
    ctx.drawImage(mark, 0, 0, 61, 61);
    txt('PACK ONE', 79, 47, 50, white, 'Headline', 'left', 222, 2);
    const set = plan.set.toUpperCase();
    let head = open ? 'MTG DRAFT   /   ' + set : set + '   /   PACK 1   /   PICK ' + plan.pick;
    txt(head, 885, 43, open ? 34 : 31, open ? white : light, 'Strong', 'right', 570, 2);
  });
}
function makeBackdrop() {
  const save = ctx,
    buf = createCanvas(W, H);
  ctx = buf.getContext('2d');
  rect(0, 0, W, H, grad(0, 0, 400, H, '#0b2338', '#040d1d', '#061326', '#020916'));
  glow(-60, 290, 970, '#2468ae', 0.45);
  glow(1000, 1260, 700, '#126271', 0.21);
  for (let i = 0; i < 12; i++)
    arc(1170, 1500, 550 + i * 65, 0, tau, color('#65c3ff', i % 3 === 0 ? 0.085 : 0.035), 1.4);
  for (let i = 0; i < 1400; i++) {
    let x = rand() * W,
      y = rand() * H;
    circle(x, y, 0.28 + rand() * 0.85, color(ice, rand() * 0.33));
  }
  ctx = save;
  return buf;
}

const card = await Promise.all(plan.cards.map((_, i) => loadImage(join(directory, 'card' + i + '.png'))));
const pool = await Promise.all(plan.prior.map((_, i) => loadImage(join(directory, 'prior' + i + '.png'))));
// Use the same image as the visible card so art never switches printings.
const art = card.map((pic) => {
  const crop = createCanvas(626, 457);
  crop
    .getContext('2d')
    .drawImage(
      pic,
      pic.width * 0.085,
      pic.height * 0.112,
      pic.width * 0.83,
      pic.height * 0.437,
      0,
      0,
      626,
      457,
    );
  return crop;
});
const back = makeBackdrop();
const measure = (s, size, font) => {
  ctx.font = size + 'px "' + font + '"';
  return ctx.measureText(s).width;
};
// Balance short labels across lines and size them before animation starts.
function lines(value, width, limit, size, font = 'Headline') {
  const words = value.trim().split(/\s+/);
  const fit = (max) => {
    const rows = [];
    for (const word of words) {
      if (rows.length && measure(rows.at(-1) + ' ' + word, size, font) <= max)
        rows[rows.length - 1] += ' ' + word;
      else rows.push(word);
    }
    return rows;
  };
  let max = width,
    rows = fit(max);
  while (rows.length > limit) {
    max *= 1.08;
    rows = fit(max);
  }
  // Avoid tiny last lines when the text can be balanced.
  while (max > width * 0.46 && rows.length > 1) {
    const attempt = fit(max * 0.94);
    if (attempt.length > rows.length) break;
    rows = attempt;
    max *= 0.94;
  }
  return rows;
}
const labels = plan.cards.map((c, i) =>
  lines(
    (c.label + (i === plan.cards.length - 1 ? '?' : '')).toUpperCase(),
    three ? 550 : 478,
    2,
    three ? 107 : 126,
  ),
);
const names = plan.cards.map((c) => lines(c.short.toUpperCase(), three ? 564 : 442, 2, three ? 74 : 96));
const details = plan.cards.map((c) =>
  lines(c.detail, three ? 574 : 448, three ? 2 : 3, three ? 44 : 48, 'Strong'),
);
const edgeY = (x) => 880 - (x - 540) * 0.074;
function twoWay() {
  for (let i = 0; i < 2; i++)
    keep(() => {
      poly(
        i
          ? [
              [0, edgeY(0)],
              [1080, edgeY(1080)],
              [W, H],
              [0, H],
            ]
          : [
              [0, 0],
              [W, 0],
              [W, edgeY(W)],
              [0, edgeY(0)],
            ],
        0,
        false,
      );
      ctx.clip();
      const q = out(t, i ? 0.74 : 0, i ? 2.0 : 1.3);
      const w = 1230 + q * 60 + 22 * t;
      const x = i ? -106 - t * 14 : -149 - t * 10;
      const y = i ? 858 : 170;
      ctx.drawImage(art[i], x, y, w, (w * 457) / 626);
      if (i === 0) {
        rect(
          0,
          0,
          W,
          960,
          grad(
            0,
            0,
            0,
            940,
            [0, '#030c1c'],
            [0.12, '#06101dd8'],
            [0.3, '#040b1408'],
            [0.53, '#060d1912'],
            [0.85, '#030a19e6'],
            [1, '#030a19'],
          ),
        );
        rect(0, 0, W, 960, grad(0, 0, 900, 0, '#061727c8', '#06142744', '#05122800'));
        glow(45, 505, 610, '#277bd7', 0.25);
      } else {
        rect(
          0,
          800,
          W,
          1150,
          grad(
            0,
            830,
            0,
            1860,
            [0, '#030c1c60'],
            [0.14, '#030c1c02'],
            [0.31, '#06122400'],
            [0.52, '#061221aa'],
            [0.78, '#081223f3'],
            [0.98, '#030b19'],
          ),
        );
        rect(0, 1670, W, 250, grad(0, 1670, 0, 1850, '#030b1900', '#030b19'));
        rect(0, 800, W, 1150, grad(340, 0, 1080, 0, '#06132100', '#0314237b'));
        glow(970, 1180, 530, '#149e9a', 0.28);
      }
    });
  sky(0.33);
  const ring = 1 + 0.13 * Math.exp(-6 * Math.max(0, t - 0.62)) * sin(15 * Math.max(0, t - 0.62));
  keep(() => {
    ctx.translate(516, edgeY(516));
    ctx.rotate(-Math.atan(0.074));
    rect(-650, -9, 1300, 18, '#020912');
    rect(-650, -2.5, 1300, 5, grad(-520, 0, 500, 0, '#ec9631', gold, white, gold, '#c57620'));
    let xx = -660 + out(t, 0.3, 1.65) * 1370;
    spark(xx, 0, 0.86, 1, gold);
  });
  keep(() => {
    ctx.translate(516, edgeY(516));
    ctx.scale(ring, ring);
    glow(0, 0, 200, gold, 0.32);
    circle(0, 0, 82, '#061326');
    circle(0, 0, 73, grad(-45, -60, 56, 45, '#fff0af', '#ffca60', '#ffae38'));
    txt('OR', 0, 27, 78, navy, 'Headline', 'center');
  });

  nameplate(true);
  for (let i = 0; i < 2; i++) {
    const z = out(t, i ? 0.82 : 0, i ? 1.57 : 0.7);
    cardAt(
      i,
      i ? 755 : 228,
      i ? 1223 - 10 * z : 488 + 13 * z,
      313 + 16 * z + sin(t * 2 + i) * 2,
      (i ? 7 : -7) + (i ? 1 : -1) * 2.5 * (1 - z),
      step(t, i ? 1.05 : 0.04, i ? 1.8 : 0.8),
    );
    const rows = labels[i],
      size = rows.length > 1 ? 127 : 167;
    keep(() => {
      shade('#020816', 24, 0, 8);
      rows.forEach((row, j) =>
        txt(
          row,
          i ? 60 : 941,
          (i ? 1460 : 764) + 14 * (1 - z) - (rows.length - j - 1) * 132,
          size,
          white,
          'Headline',
          i ? 'left' : 'right',
          i ? 454 : 496,
        ),
      );
    });
  }
}
function threeWay() {
  for (let i = 0; i < 3; i++)
    keep(() => {
      const top = 184 + i * 461,
        flip = i === 1;
      poly(
        [
          [0, top + 17],
          [W, top - 17],
          [W, top + 444],
          [0, top + 478],
        ],
        0,
        false,
      );
      ctx.clip();
      const zoom = out(t, 0.38 * i, 1.25 + 0.38 * i);
      ctx.drawImage(art[i], -70 - zoom * 22, top - 155, 1200 + 44 * zoom, 876 + 32 * zoom);
      rect(0, top - 20, W, 505, grad(0, top, 0, top + 450, '#0310267d', '#03102640', '#030b1cee'));
      rect(
        0,
        top - 20,
        W,
        505,
        grad(flip ? 0 : W, 0, flip ? W : 0, 0, '#041225b0', '#02132744', '#020d1b11'),
      );
      line(0, top + 17, W, top - 17, gold, 5);
      cardAt(
        i,
        flip ? 779 : 215,
        top + 228,
        269 + 11 * zoom,
        flip ? 6 : -6,
        step(t, i * 0.7, i * 0.7 + 0.74),
      );
      const rows = labels[i];
      keep(() => {
        shade('#020816', 25, 0, 8);
        rows.forEach((row, j) =>
          txt(
            row,
            flip ? 58 : 943,
            top + 357 - 103 * (rows.length - j - 1) - zoom * 12,
            rows.length === 1 ? 119 : 102,
            white,
            'Headline',
            flip ? 'left' : 'right',
            548,
          ),
        );
      });
    });
  rect(0, 1514, W, 70, grad(0, 1514, 0, 1584, '#030c1c00', '#030c1c'));
  sky(0.35);
  nameplate(true);
}
function cardAt(i, cx, cy, w, deg, shine = 0, win = 0) {
  let h = (w * 1040) / 744;
  keep(() => {
    ctx.translate(cx, cy);
    ctx.rotate((deg * Pi) / 180);
    if (win > 0) {
      glow(0, 0, w * 1.02, gold, win * 0.38);
    }
    keep(() => {
      shade('#000817c0', 24, 4, 15);
      rect(-w / 2 - 3, -h / 2 - 3, w + 6, h + 6, '#01040b', w * 0.06);
    });
    rect(
      -w / 2 - 3,
      -h / 2 - 3,
      w + 6,
      h + 6,
      win ? grad(-w / 2, -h / 2, w / 2, h / 2, '#fff3a4', '#ef9d24', '#ffe79b') : '#c0d4ed8c',
      w * 0.06,
    );
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, w * 0.05);
    ctx.clip();
    ctx.drawImage(card[i], -w / 2, -h / 2, w, h);
    if (shine > 0 && shine < 1) {
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, w * 0.05);
      ctx.clip();
      let sx = w * (-1.42 + 2.8 * shine);
      ctx.translate(sx, 0);
      ctx.rotate(0.33);
      rect(
        -w * 0.28,
        -h * 1.4,
        w * 0.56,
        h * 2.8,
        grad(-w * 0.28, 0, w * 0.28, 0, '#c2e7ff00', '#fffbea15', '#fffdfb52', '#deffff11', '#ffffff00'),
      );
    }
  });
}
function trophy(x, y, s) {
  keep(() => {
    ctx.translate(x, y);
    ctx.scale(s, s);
    const g = grad(-50, 0, 48, 0, '#bd6723', '#ffc449', '#fff5bd', '#ffc73d', '#d48514');
    ctx.lineWidth = 11;
    ctx.strokeStyle = '#ebaa35';
    ctx.beginPath();
    ctx.moveTo(-36, -38);
    ctx.lineTo(-59, -38);
    ctx.bezierCurveTo(-58, 0, -39, 10, -18, 10);
    ctx.moveTo(36, -38);
    ctx.lineTo(59, -38);
    ctx.bezierCurveTo(58, 0, 39, 10, 18, 10);
    ctx.stroke();
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-44, -50);
    ctx.lineTo(44, -50);
    ctx.bezierCurveTo(44, -6, 27, 16, 7, 20);
    ctx.lineTo(7, 28);
    ctx.quadraticCurveTo(9, 39, 27, 39);
    ctx.lineTo(27, 46);
    ctx.lineTo(-27, 46);
    ctx.lineTo(-27, 39);
    ctx.quadraticCurveTo(-9, 39, -7, 28);
    ctx.lineTo(-7, 20);
    ctx.bezierCurveTo(-27, 14, -44, -5, -44, -50);
    ctx.fill();
    rect(-49, -53, 98, 9, '#ffe197', 3);
    rect(-34, 44, 68, 9, '#ecaa2d', 2);
    poly(
      Array.from({ length: 10 }, (_, i) => [
        (i % 2 ? 9 : 21) * sin((Pi * i) / 5),
        -18 - (i % 2 ? 9 : 21) * cos((Pi * i) / 5),
      ]),
      '#a2581c',
    );
  });
}
function stampTrophy(x, y, scale, width, elapsed) {
  const stamp = out(elapsed, 0, 0.36);
  if (stamp > 0)
    fade(stamp, () => {
      glow(x, y, 245, '#ffbd52', 0.24);
      keep(() => {
        ctx.translate(x, y);
        let u = elapsed,
          r = 0.9 + 0.1 * stamp + 0.12 * sin(u * 15) * Math.exp(-u * 5);
        ctx.scale(scale * r, scale * r);
        ctx.rotate(-0.052);
        keep(() => {
          shade('#030710c0', 21, 0, 11);
          poly(
            [
              [-209, -63],
              [221, -63],
              [198, 60],
              [-228, 60],
            ],
            grad(-168, -62, 174, 65, '#ffe388', '#fff1c5', '#ffb33b', '#fff1a8'),
          );
        });
        poly(
          [
            [-203, -56],
            [213, -56],
            [192, 53],
            [-219, 53],
          ],
          '#1c1923',
        );
        trophy(-143, -1, 0.68);
        txt('TROPHY PICK', -79, 18, 58, gold, 'Headline', 'left', 252);
        spark(181, -54, 1.04, Math.max(0.04, 1 - step(elapsed, 0.2, 0.87)), white);
      });
      const progress = step(elapsed, 0.06, 1.23);
      if (progress < 1)
        for (let j = 0; j < 35; j++) {
          const angle = j * 5.1,
            r = 180 + out(progress, 0, 1) * (100 + (155 * (j % 8)) / 8),
            dx = cos(angle) * r,
            dy = sin(angle) * r * 0.85 + 90 * progress ** 2;
          if (x + dx > width) continue;
          line(
            x + dx,
            y + dy,
            x + dx + cos(angle) * 14 * (1 - progress),
            y + dy + sin(angle) * 17 * (1 - progress),
            color(gold, 0.88 * (1 - progress)),
            4,
          );
        }
    });
}

const counts = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN'];
function showPool() {
  const dt = (frame - cues.prior.start) / F;
  sky(0.9);
  nameplate();
  const total = pool.length;
  txt(
    total === 1 ? 'YOUR FIRST PICK' : 'YOUR FIRST ' + counts[total] + ' PICKS',
    59,
    300,
    119,
    white,
    'Headline',
    'left',
    895,
  );
  // Seven cards use a shorter third row, never an eighth empty slot.
  const layout = [[1], [1, 1], [1, 2], [2, 2], [2, 2, 1], [2, 2, 2], [2, 2, 3]][total - 1];
  let index = 0;
  const gap = 20,
    rowH = Math.min(610, Math.floor(1240 / layout.length));
  layout.forEach((columns, row) => {
    const w = Math.min(columns === 1 ? 670 : 438, (900 - gap * (columns - 1)) / columns);
    const h = Math.min(rowH - gap, w * 1.08);
    for (let col = 0; col < columns; col++) {
      const i = index++,
        pic = pool[i],
        p = out(dt, -0.06 + row * 0.021, 0.14 + row * 0.021);
      const x = 505 + (col - (columns - 1) / 2) * (w + gap),
        y = 325 + rowH * row + rowH / 2 + (1240 - layout.length * rowH) / 2;
      keep(() => {
        ctx.translate(x, y + 46 * (1 - p) - dt * 3);
        const z = 0.95 + 0.05 * p + 0.003 * dt;
        ctx.scale(z, z);
        ctx.translate(-w / 2, -h / 2);
        keep(() => {
          shade('#010710ed', 17, 2, 12);
          rect(-2, -2, w + 4, h + 4, '#bed7ecaf', 22);
        });
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, 20);
        ctx.clip();
        rect(0, 0, w, h, '#080e16');
        const side = pic.width * 0.956;
        ctx.drawImage(
          pic,
          0.022 * pic.width,
          0.015 * pic.height,
          side,
          (side * (h - 43)) / w,
          0,
          0,
          w,
          h - 43,
        );
        rect(0, h - 115, w, 72, grad(0, h - 115, 0, h - 43, '#01071300', '#040a14'));
        rect(0, h - 43, w, 44, '#040a14');
        const name = plan.prior[i].name;
        const short = name.split(',')[0];
        const label = plan.prior.some((c) => c.name !== name && c.name.startsWith(short)) ? name : short;
        const rows = lines(label, w - 28, 2, columns === 3 ? 38 : 48);
        rows.forEach((s, j) =>
          txt(
            s,
            w / 2,
            h - 14 - (rows.length - j - 1) * 42,
            columns === 3 ? 38 : 48,
            white,
            'Headline',
            'center',
            w - 28,
          ),
        );
      });
    }
  });
}

function header() {
  nameplate();
  const until = (cues.choose.start - frame) / F;
  const elapsed = (frame - cues.votes.start) / F,
    ad = (frame - cues.end.start) / F;
  if (ad >= 0) {
    const dy = 28 * (1 - out(ad, 0, 0.25));
    txt('PackOne.pro', 59, 280 + dy, 126, gold, 'Strong', 'left', 852, -4);
    txt('Play 8 more free', 65, 349 + dy, 50, white, 'Strong', 'left', 420);
    circle(507, 335 + dy, 5.7, gold);
    txt('Link in profile', 553, 349 + dy, 46, ice, 'Strong', 'left', 357);
  } else if (elapsed >= 0) {
    const dx = -24 * (1 - out(elapsed, 0, 0.23));
    const other = plan.other === 1 ? '1 picked another card' : plan.other + ' picked other cards';
    const tie = plan.cards.filter((c) => c.votes === Math.max(...plan.cards.map((x) => x.votes))).length > 1;
    txt(plan.players + ' PLAYERS VOTED', 63, 285 + dx, 122, white, 'Headline', 'left', 865);
    txt(
      [tie ? 'Tie for first' : '', plan.other ? other : ''].filter(Boolean).join('  •  ') || 'On PackOne.pro',
      68,
      350 + dx,
      47,
      ice,
      'Strong',
      'left',
      865,
    );
  } else if (until > 0) {
    const q = ease(until, 0, 0.22);
    txt('WHAT’S YOUR PICK?', 63, 314 - 13 * (1 - q), 131, white, 'Headline', 'left', 897);
  } else {
    const x = 841,
      y = 268,
      u = clamp(1 + until / 3);
    txt(cues.choose.caption.toUpperCase(), 63, 322, 134, white, 'Headline', 'left', 629);
    const digit = Math.ceil((cues.votes.start - frame) / F);
    const pop = (1 - step((frame - cues.choose.start) % F, 0, 10)) ** 2;
    glow(x, y, 174, gold, 0.15 + pop * 0.16);
    circle(x, y, 96, '#0f233b');
    arc(x, y, 94, 0, tau, '#274059', 13);
    arc(x, y, 94, -Pi * 0.5, -Pi * 0.5 + tau * u, gold, 13);
    circle(x + 94 * sin(tau * u), y - 94 * cos(tau * u), 7, white);
    keep(() => {
      ctx.translate(x, y);
      ctx.scale(1 + 0.12 * pop, 1 + 0.12 * pop);
      txt(String(digit), 0, 46, 137, gold, 'Headline', 'center');
    });
  }
}

function banner(i, y, emph, won) {
  const half = three ? 187 : 284,
    ytop = y - half,
    bt = y + half;
  const accent = accents[i],
    border = won ? gold : accent;
  keep(() => {
    poly(
      [
        [0, ytop + 7],
        [W, ytop - 10],
        [W, bt - 7],
        [0, bt + 10],
      ],
      0,
      false,
    );
    ctx.clip();
    rect(0, ytop - 18, W, 620, '#0c1b2d');
    fade(0.51 + 0.19 * emph, () => {
      const w = 1160 + sin(0.7 * t + i) * 65;
      ctx.drawImage(art[i], -50 - 42 * sin(t * 0.7), y - 390, w, (w * 457) / 626);
    });
    rect(
      0,
      ytop - 18,
      W,
      620,
      grad(0, 0, 1030, 0, [0, '#08152936'], [0.45, '#07111db0'], [0.8, '#08192ac9'], [1, '#06112368']),
    );
    rect(0, ytop - 18, W, 620, grad(0, ytop, 0, bt, '#0310237d', '#08182a3b', '#07142166'));
    if (won)
      rect(
        0,
        ytop - 18,
        W,
        620,
        grad(
          0,
          0,
          1070,
          0,
          color('#ffbb24', 0.22 * won),
          color('#c47708', 0.09 * won),
          color('#c77c2b', 0.13 * won),
        ),
      );
    glow(123 + 75 * emph, y, 533, accent, 0.16 + 0.18 * emph);
    if (emph > 0) glow(475, ytop + 67, 392, accent, 0.21 * emph);
    line(0, ytop + 8, W, ytop - 9, color(border, 0.46 + 0.53 * won), 4);
    line(0, bt + 9, W, bt - 8, color(border, 0.35 + 0.64 * won), 4);
  });
}

function optionText(i, y, won) {
  const c = plan.cards[i],
    accent = accents[i],
    x = three ? 354 : 492;
  const reveal = (frame - cues.votes.start) / F,
    v = out(reveal, 0, 0.71);
  const appear = out((frame - cues.ask.start) / F, 0, 0.25);
  const top = y - (three ? 161 : 232) - (three ? 0 : 10 * v);
  const width = three ? 572 : 446;
  const titleHeight = three ? 140 : 166;
  const center = top + (three ? 57 : 78) + titleHeight / 2;
  fade(appear, () => {
    ctx.translate(105 * (1 - appear), 0);
    tag(c.letter, x, top, accent, three ? 60 : 72, three ? 46 : 57);
    txt(
      c.badge.toUpperCase(),
      x + (three ? 78 : 95),
      top + (three ? 37 : 45),
      three ? 40 : 45,
      accent,
      'Strong',
      'left',
      width - 102,
      2.5,
    );
    const rows = names[i],
      size = three ? 74 : 96;
    rows.forEach((name, j) =>
      txt(
        name,
        x,
        center + size * 0.34 + ((j - (rows.length - 1) / 2) * titleHeight) / 2,
        size,
        white,
        'Headline',
        'left',
        width,
      ),
    );
    const yy = y + (three ? 58 : 49);
    fade(1 - ease(reveal, 0, 0.11), () => {
      line(x + 1, yy - 20, x + width * appear, yy - 20, color(accent, 0.75), 3);
      const desc = details[i];
      desc.forEach((s, j) =>
        txt(
          s,
          x,
          yy + (three ? 26 : 44) + j * (three ? 48 : 59),
          three ? 44 : 48,
          j === 1 ? accent : white,
          'Strong',
          'left',
          width,
        ),
      );
    });
    fade(out(reveal, 0.1, 0.4), () => {
      const col = won ? gold : accent;
      const baseline = y + (three ? 114 : 146) + (1 - v) * 25;
      const scale = three ? 102 : 160;
      const dx = three ? 138 : 184;
      txt(String(c.votes), x, baseline, scale, col, 'Headline', 'left', dx - 10);
      txt(c.votes === 1 ? 'vote' : 'votes', x + dx, baseline - 1, three ? 47 : 60, light, 'Strong');
      const barY = y + (three ? 139 : 179);
      rect(x, barY, width, 15, '#ffffff38', 7.5);
      rect(x, barY, Math.max(4, ((width * c.votes) / plan.players) * v), 15, col, 7);
    });
  });
}
function comparison() {
  sky(0.92);
  header();
  // Use the measured option take for card accents. No rank or trophy data
  // affects a frame before the countdown has fully elapsed.
  const beat = (cues.option.end - cues.option.start - 10) / F / plan.cards.length;
  const reveal = (frame - cues.trophy.start) / F;
  plan.cards.forEach((c, i) => {
    const y = three ? 573 + 396 * i : 665 + 603 * i;
    const focus = (frame - cues.option.start) / F - i * beat;
    const a = ease(focus, -0.09, 0.16) - ease(focus, beat - 0.25, beat);
    const won = reveal >= 0 && c.letter === plan.trophy ? out(reveal, 0, 0.43) : 0;
    banner(i, y, a, won);
    const width = (three ? 257 : 396) + (three ? 12 : 22) * a + 8 * won + 3 * sin(2.5 * t + i);
    const x = three ? 187 : 252;
    cardAt(
      i,
      x,
      y,
      width,
      -1 + 0.75 * sin(t * 1.75 + i) + a,
      won ? step(reveal, 0.08, 0.92) : step(focus, 0, beat * 0.85),
      won,
    );
    optionText(i, y, won);
    if (won) stampTrophy(x - 5, y + (three ? 104 : 145), three ? 0.69 : 1, three ? 337 : 460, reveal);
  });
  const rim = out((frame - cues.votes.start) / F, 0, 0.38);
  if (rim > 0 && rim < 1) {
    const x = mix(-100, 1220, rim);
    spark(x, (three ? 771 : 970) - (x - 540) * 0.018, 0.84, 1 - rim * 0.8, ice);
  }
}

const credit = plan.credit ? lines(plan.credit, 862, 3, 37, 'Strong') : [];
function draw(n) {
  frame = n;
  t = n / F;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(back, 0, 0);
  if (frame < cues.hook.end) {
    if (three) threeWay();
    else twoWay();
  } else if (frame < cues.ask.start) showPool();
  else comparison();
  if (credit.length) {
    rect(48, 1580, 892, 18 + credit.length * 40, '#031124ed', 12);
    credit.forEach((row, j) => txt(row, 63, 1618 + j * 40, 37, white, 'Strong', 'left', 862));
  }
}
for (let n = 0; n < timeline.at(-1).end; n++) {
  draw(n);
  if (!process.stdout.write(Buffer.from(cvs.data()))) await once(process.stdout, 'drain');
}
