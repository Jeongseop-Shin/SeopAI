'use strict';
/**
 * 창밖 풍경.
 *
 * 가로는 출근부터 퇴근까지의 시간이다. 해의 위치가 곧 지금 시각이고,
 * 큰 건물의 불 켜진 창문 하나가 남은 할 일 하나다. 다 끝내면 불이 모두 꺼진다.
 */
const scene = (() => {
  const H = 300;
  const GROUND = 242;
  const PAD = 34;
  const COLS = 6;
  const ROWS = 5;
  const box = $('scene');
  let lit = new Map(); // 창문 번호 -> 할 일 id
  let panes = [];

  // 하루의 진행도: 0이 출근, 1이 퇴근. 해가 지는 때가 곧 퇴근 시간이다.
  const SKY = [
    [-0.40, '#0d1033', '#1a1f52', '#343a7c', '#0f1230', '#23275a'],
    [-0.12, '#2c3576', '#8a6fa8', '#f3b08f', '#2d2f63', '#7b6a9c'],
    [0.04, '#2a6fcd', '#5c9ce4', '#d8ebfb', '#3a4c9c', '#8fb0e4'],
    [0.40, '#1f6dd4', '#4a96ea', '#c3e2fb', '#3a4fa8', '#86aee8'],
    [0.78, '#2d68c0', '#6f95cf', '#fbdca6', '#37458f', '#a9a6c8'],
    [0.97, '#37419a', '#b8629a', '#ff9a62', '#282558', '#8d5484'],
    [1.12, '#1a1c50', '#573a7c', '#c25e7c', '#191a42', '#4d3a73'],
    [1.40, '#0d1033', '#1a1f52', '#343a7c', '#0f1230', '#23275a'],
  ];
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const blend = (a, b, k) => `#${rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
  function colors(t) {
    if (t <= SKY[0][0] || t >= SKY.at(-1)[0]) return SKY[0].slice(1);
    const i = SKY.findIndex((k) => k[0] > t);
    const [a, b] = [SKY[i - 1], SKY[i]];
    const k = (t - a[0]) / (b[0] - a[0]);
    return a.slice(1).map((c, n) => blend(c, b[n + 1], k));
  }

  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}, ...children) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  }
  const rect = (x, y, width, height, fill, more = {}) => svg('rect', { x, y, width, height, fill, ...more });

  /** 항상 같은 모양이 나오는 난수. 새로 그려도 건물이 바뀌지 않는다. */
  function dice(seed) {
    let n = seed;
    return (from, to) => {
      n = (n * 16807) % 2147483647;
      return from + (n / 2147483647) * (to - from);
    };
  }

  const progress = (min) => {
    const [a, b] = [toMin(S.settings.workStart), toMin(S.settings.workEnd)];
    return (min - a) / (b - a);
  };
  const xOf = (t, w) => PAD + t * (w - PAD * 2);

  function skyline(w, fill, seed, low, high, roofs) {
    const roll = dice(seed);
    const g = svg('g', { fill });
    for (let x = -20; x < w + 20;) {
      const bw = Math.round(roll(30, 66));
      const bh = Math.round(roll(low, high));
      const top = GROUND - bh;
      g.append(rect(x, top, bw, bh + 2, fill));
      const kind = roll(0, 5);
      if (roofs && kind < 1) g.append(rect(x + bw / 2 - 1.5, top - 24, 3, 24, fill));
      else if (roofs && kind < 2) g.append(rect(x + 8, top - 10, bw - 16, 10, fill));
      else if (roofs && kind < 3) g.append(svg('path', { d: `M${x} ${top}L${x + bw} ${top - 18}V${top}Z` }));
      if (roofs) {
        for (let wy = top + 11; wy < GROUND - 12; wy += 15) {
          for (let wx = x + 8; wx < x + bw - 11; wx += 12) g.append(rect(wx, wy, 5, 7, '#ffffff', { opacity: 0.07 }));
        }
      }
      x += bw + Math.round(roll(roofs ? 4 : -4, roofs ? 22 : 5));
    }
    return g;
  }

  function cloud(x, y, size, opacity, speed) {
    return svg('g', { class: `cloud ${speed}`, opacity },
      svg('path', {
        fill: '#fff',
        transform: `translate(${x} ${y}) scale(${size})`,
        d: 'M18 34C8 34 0 28 0 20S9 7 17 8C21 2 29 0 37 2s12 6 14 10c10-3 22 2 23 11s-7 11-15 11Z',
      }));
  }

  function tree(x, size, fill) {
    return svg('g', {}, rect(x - 1.5, GROUND - size, 3, size, fill), svg('ellipse', { cx: x, cy: GROUND - size - 4, rx: size * 0.42, ry: size * 0.62, fill }));
  }

  function tower(w, night) {
    const width = 154;
    const x = Math.round(Math.min(w * 0.64, w - width - 70));
    const height = 128;
    const top = GROUND - height;
    const wall = night ? '#2b3068' : '#f5f7ff';
    const glass = night ? '#1a1d45' : '#a9bbe6';
    const g = svg('g', {},
      rect(x, top, width, height, wall),
      rect(x + width - 12, top, 12, height, night ? '#232757' : '#dfe5f8'),
      rect(x - 5, top - 5, width + 10, 7, night ? '#363c7c' : '#ffffff'));
    panes = [];
    for (let r = 0; r < ROWS; r += 1) {
      for (let c = 0; c < COLS; c += 1) {
        const pane = rect(x + 12 + c * 21.5, top + 13 + r * 20, 15, 13, glass, { class: 'pane', rx: 1.5 });
        pane.append(svg('title'));
        panes.push(pane);
        g.append(pane);
      }
    }
    g.append(rect(x + width / 2 - 13, GROUND - 14, 26, 14, night ? '#141638' : '#5b6cab'));

    // 옥상 전광판
    const bw = 190;
    const bx = x + width / 2 - bw / 2;
    g.append(
      rect(x + 26, top - 22, 4, 20, '#4a5191'), rect(x + width - 30, top - 22, 4, 20, '#4a5191'),
      rect(bx, top - 64, bw, 44, '#14173a', { rx: 5 }),
      rect(bx + 4, top - 60, bw - 8, 36, 'none', { rx: 3, stroke: '#3d4488' }),
      svg('text', { id: 'sign', x: bx + bw / 2, y: top - 35, 'text-anchor': 'middle' }));
    return g;
  }

  function draw() {
    const w = box.clientWidth;
    if (!w || !S.today) return;
    const now = new Date();
    const min = now.getHours() * 60 + now.getMinutes();
    const t = progress(min);
    const [top, mid, low, near, far] = colors(t);
    const night = t < -0.12 || t > 1.04;

    const art = svg('svg', { class: 'art', width: w, height: H, viewBox: `0 0 ${w} ${H}`, 'aria-hidden': 'true' },
      svg('defs', {},
        svg('linearGradient', { id: 'sky', x1: 0, y1: 0, x2: 0, y2: 1 },
          svg('stop', { offset: 0, 'stop-color': top }),
          svg('stop', { offset: 0.64, 'stop-color': mid }),
          svg('stop', { offset: 1, 'stop-color': low })),
        svg('radialGradient', { id: 'glow' },
          svg('stop', { offset: 0, 'stop-color': '#fff3c4', 'stop-opacity': 0.85 }),
          svg('stop', { offset: 1, 'stop-color': '#fff3c4', 'stop-opacity': 0 }))),
      rect(0, 0, w, GROUND + 2, 'url(#sky)'));

    if (night) {
      const roll = dice(77);
      for (let i = 0; i < w / 14; i += 1) {
        art.append(svg('circle', { cx: roll(0, w), cy: roll(4, 150), r: roll(0.5, 1.4), fill: '#fff', opacity: roll(0.3, 0.9) }));
      }
      const mx = w * 0.46;
      art.append(svg('circle', { cx: mx, cy: 70, r: 52, fill: 'url(#glow)', opacity: 0.35 }),
        svg('path', { d: `M${mx + 5} 52a19 19 0 1 0 13 31a16 16 0 0 1 -13 -31Z`, fill: '#fdf3cf' }));
    }
    if (t > -0.06 && t < 1.06) {
      const x = xOf(t, w);
      const y = GROUND - 66 - Math.sin(Math.max(0, Math.min(1, t)) * Math.PI) * 56;
      art.append(svg('circle', { cx: x, cy: y, r: 74, fill: 'url(#glow)' }),
        svg('circle', { cx: x, cy: y, r: 19, fill: t > 0.88 ? '#ffd9a0' : '#fff6d6' }));
    }
    const puff = night ? 0.1 : 0.75;
    art.append(
      w > 720 ? cloud(w * 0.5, 34, 0.95, puff * 0.85, 'slow') : '',
      cloud(w * 0.88, 66, 0.95, puff * 0.7, 'slower'),
      cloud(w * 0.4, 138, 0.7, puff * 0.5, 'slower'),
      svg('path', { fill: far, opacity: 0.75, d: `M0 ${GROUND}V200C${w * 0.1} 168 ${w * 0.2} 160 ${w * 0.32} 186S${w * 0.55} 214 ${w * 0.7} 190S${w * 0.92} 172 ${w} 196V${GROUND}Z` }),
      skyline(w, far, 4211, 34, 82, false),
      skyline(w, near, 915, 22, 64, true),
      tower(w, night));
    for (const [at, size] of [[0.05, 20], [0.17, 26], [0.31, 18], [0.45, 25], [0.585, 21], [0.9, 24], [0.965, 18]]) {
      art.append(tree(Math.round(w * at), size, blend(near, night ? '#0c2a35' : '#1f7a63', 0.6)));
    }

    // 길 위의 시간표
    const street = night ? '#0f1129' : '#1c2046';
    art.append(rect(0, GROUND, w, H - GROUND, street));
    document.documentElement.style.setProperty('--street', street); // 바로 아래 마감 줄이 길과 이어져 보이게
    const from = toMin(S.settings.workStart);
    const to = toMin(S.settings.workEnd);
    const every = (to - from) / 60 > 12 ? 120 : 60;
    for (let m = Math.ceil(from / 60) * 60; m <= to; m += every) {
      const x = xOf(progress(m), w);
      art.append(rect(x - 0.5, GROUND, 1, 6, '#7d85c2'),
        svg('text', { class: 'hour', x, y: GROUND + 19, 'text-anchor': 'middle' }, String(m / 60)));
    }
    if (t >= 0 && t <= 1) art.append(rect(xOf(t, w) - 1.5, GROUND, 3, 8, '#ffc93c'));

    box.querySelector('.art')?.remove();
    box.prepend(art);
    lit = new Map();
    light(false);
    words(t, min);
    placeEvents(w);
  }

  /** 할 일마다 정해진 창문을 쓴다. 하나를 끝내도 다른 불은 자리를 옮기지 않는다. */
  function light(animate = true) {
    const open = S.todos.filter((x) => !x.done).slice(0, panes.length);
    const ids = new Set(open.map((x) => x.id));
    const next = new Map([...lit].filter(([, id]) => ids.has(id)));
    const placed = new Set(next.values());
    for (const todo of open) {
      if (placed.has(todo.id)) continue;
      let n = [...todo.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % panes.length;
      while (next.has(n)) n = (n + 1) % panes.length;
      next.set(n, todo.id);
    }
    lit = next;
    panes.forEach((pane, n) => {
      const todo = open.find((x) => x.id === lit.get(n));
      pane.classList.toggle('still', !animate);
      pane.classList.toggle('on', Boolean(todo));
      pane.classList.toggle('later', Boolean(todo && (!todo.date || todo.date > S.today)));
      pane.querySelector('title').textContent = todo ? todo.task : '';
      pane.onclick = todo ? () => editTodo(todo.id) : null;
    });
  }

  function words(t, min) {
    $('scene-date').textContent = longDate(S.today);
    const left = S.todos.filter((x) => !x.done && x.date && x.date <= S.today);
    const late = left.filter((x) => x.date < S.today).length;
    const hhmm = `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    const next = itemsOn(S.today).find((i) => i.time && i.time >= hhmm);
    const doneToday = S.todos.some((x) => x.done && x.date === S.today);
    const lines = [];
    if (left.length) lines.push(late ? `오늘까지 ${left.length}개 남았어요. ${late}개는 날짜가 지났어요.` : `오늘 할 일이 ${left.length}개 남았어요.`);
    else lines.push(doneToday ? '오늘 할 일을 다 끝냈어요.' : '오늘로 잡힌 할 일이 없어요.');
    if (next) lines.push(`다음은 ${next.time} ${next.text}.`);
    $('scene-brief').textContent = lines.join('\n');

    const gap = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
    const weekend = ['토', '일'].includes(dayOf(S.today));
    const from = toMin(S.settings.workStart);
    const to = toMin(S.settings.workEnd);
    $('sign').textContent = weekend ? '쉬는 날' : t < 0 ? `출근까지 ${gap(from - min)}` : t < 1 ? `퇴근까지 ${gap(to - min)}` : '퇴근!';
  }

  /** 오늘 시간이 정해진 일을 길 위에 세운다. 겹치면 오른쪽으로 밀고, 자리가 없으면 뺀다. */
  function placeEvents(w) {
    const nodes = itemsOn(S.today).filter((i) => i.time && progress(toMin(i.time)) >= 0 && progress(toMin(i.time)) <= 1)
      .map((i) => {
        const node = el(i.todo ? 'button' : 'span', { className: `event ${i.kind}`, title: `${i.time} ${i.text}` }, el('b', { textContent: i.time }), i.text);
        if (i.todo) { node.type = 'button'; node.onclick = () => editTodo(i.todo.id); }
        return [node, xOf(progress(toMin(i.time)), w)];
      });
    $('events').replaceChildren(...nodes.map(([n]) => n));
    let edge = 8;
    for (const [node, x] of nodes) {
      const left = Math.max(edge, Math.min(x - 10, w - node.offsetWidth - 8));
      if (left + node.offsetWidth > w - 6) { node.remove(); continue; }
      node.style.left = `${left}px`;
      edge = left + node.offsetWidth + 6;
    }
  }

  function isNight() {
    const now = new Date();
    const t = progress(now.getHours() * 60 + now.getMinutes());
    return t < -0.12 || t > 1.04;
  }

  new ResizeObserver(draw).observe(box);
  return {
    draw,
    isNight,
    update() {
      light();
      const now = new Date();
      const min = now.getHours() * 60 + now.getMinutes();
      if ($('sign')) words(progress(min), min);
      placeEvents(box.clientWidth);
    },
  };
})();
