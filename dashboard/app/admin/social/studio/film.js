import { City } from './vienna';
import { districts } from '@/lib/district-names';

/* Original short-form animations. All values come from the editable inputs. */
export const Film = (() => {
  const W = 1080,
    H = 1920,
    FPS = 30,
    seconds = 16;
  const paper = '#fbf6e9',
    ivory = '#fff4d9',
    dark = '#132d37',
    ink = '#242120',
    red = '#cc3022',
    gold = '#ffd168',
    green = '#215756',
    sage = '#8fcec1',
    brick = '#f35539';
  const unit = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
  const n = (v) => unit.format(v);
  let C;
  const clamp = (t) => Math.max(0, Math.min(t, 1));
  const ease = (t) => 1 - (1 - clamp(t)) ** 4;
  const smooth = (t) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t));
  const motion = (t, start, stop) => smooth((t - start) / (stop - start));
  function push(x, y, fn, scale = 1, angle = 0, alpha = 1) {
    C.save();
    C.translate(x, y);
    C.rotate(angle);
    C.scale(scale, scale);
    C.globalAlpha *= clamp(alpha);
    fn();
    C.restore();
  }
  const box = (x, y, w, h, col, r = 0) => {
    C.fillStyle = col;
    C.beginPath();
    C.roundRect(x, y, w, h, r);
    C.fill();
  };
  const disc = (x, y, r, col) => {
    C.fillStyle = col;
    C.beginPath();
    C.arc(x, y, r, 0, Math.PI * 2);
    C.fill();
  };
  function line(x1, y1, x2, y2, stroke, w) {
    C.beginPath();
    C.moveTo(x1, y1);
    C.lineTo(x2, y2);
    C.lineWidth = w;
    C.strokeStyle = stroke;
    C.stroke();
  }
  function text(str, x, y, size, weight, color, max = 840, align = 'left', sp = -0.028) {
    C.save();
    C.fillStyle = color;
    C.textAlign = align;
    C.textBaseline = 'alphabetic';
    const setFont = () => {
      C.font = weight + ' ' + size + 'px "Outfit Variable"';
      C.letterSpacing = (size * sp).toFixed(2) + 'px';
    };
    setFont();
    const width = C.measureText(str).width;
    if (width > max) {
      size *= max / width;
      setFont();
    }
    C.fillText(str, x, y);
    const ret = C.measureText(str).width;
    C.restore();
    return ret;
  }
  function accent(x, y, width, value, color) {
    C.save();
    C.lineCap = 'round';
    C.strokeStyle = color;
    C.lineWidth = 11;
    C.beginPath();
    C.moveTo(x, y);
    const p = clamp(value);
    C.quadraticCurveTo(x + width * p * 0.5, y - 14 * p, x + width * p, y - 28 * p + 30 * p * p);
    C.stroke();
    C.restore();
  }
  function mark(t, data, day) {
    const color = day ? ink : ivory,
      hi = day ? red : gold;
    push(
      80,
      194,
      () => {
        C.fillStyle = day ? red : '#ff664b';
        C.fill(new Path2D('M1 12 13 3v26H1zm15-9 7 5.25V29h-7zm10 7.5 5 3.75V29h-5z'));
      },
      1.7,
    );
    text('Immo-Wien', 146, 237, 50, 720, color, 328);
    text(
      day ? data.date.split('-').reverse().join('.') : 'RECHENBEISPIEL',
      923,
      233,
      32,
      610,
      day ? '#665042' : sage,
      382,
      'right',
      0.053,
    );
    line(82, 274, 923, 274, day ? '#bbad98' : '#40646b', 4);
    line(82, 274, 82 + 841 * (t / seconds), 274, hi, 6);
  }
  function tag(str, x, y, fill, color, angle = 0, max = 770) {
    push(
      x,
      y,
      () => {
        C.font = '660 42px "Outfit Variable"';
        C.letterSpacing = '0px';
        const w = Math.min(C.measureText(str).width + 67, max);
        box(0, -54, w, 78, fill, 10);
        text(str, w / 2, 1, 42, 665, color, w - 40, 'center', 0);
      },
      1,
      angle,
    );
  }
  function scene(t, a, b, fn, dy = 50) {
    if (t < a || t >= b) return;
    const from = a === 0 ? 1 : ease((t - a) / 0.32),
      to = b >= seconds ? 0 : motion(t, b - 0.2, b);
    push(0, (1 - from) * dy - to * dy, fn, 1, 0, from * (1 - to));
  }
  function reveal(t, start, fn, d = 55, x = 0) {
    const u = ease((t - start) / 0.42);
    if (u > 0) push(x * (1 - u), d * (1 - u), fn, 1, 0, u);
  }
  const forDeal = (what) =>
    ['Ein Balkon', 'Ein Garten'].includes(what) ? 'einen ' + what.slice(4) : what[0].toLowerCase() + what.slice(1);
  function hr(tot) {
    const h = Math.floor(tot / 60),
      m = tot % 60;
    return [h ? h + ' Std.' : '', m ? m + ' Min.' : ''].filter(Boolean).join(' ');
  }
  function apartment(t, data) {
    const a = data.list,
      price = n(data.price) + ' €';
    const expand = motion(t, 1.63, 2.44) - motion(t, 12.63, 13.59);
    City.skyline(C, t, true, expand);
    mark(t, data, true);
    scene(t, 0, 2.46, () => {
      const p = ease((t + 0.15) / 0.68);
      push(82, 475, () => text(price, 0, 0, 179, 788, red, 839), 0.963 + 0.037 * p);
      text('Wie viel Platz', 81, 637, 131, 710, ink, 840);
      text('in Wien?', 80, 771, 135, 710, ink);
      accent(86, 804, 451, ease((t - 0.05) / 0.45), red);
      reveal(t, 0.36, () => tag('3 Wohnungen zum selben Preis', 86, 937, green, ivory, -0.025), 25);
    });
    scene(t, 2.46, 9.42, () => {
      text(price, 80, 453, 154, 765, ink);
      text('Angebotspreis pro Wohnung', 86, 528, 52, 510, '#675047');
    });
    scene(t, 9.42, 12.63, () => {
      const diff = a[2].area - a[0].area;
      text(n(diff) + ' m²', 82, 452, 156, 770, red);
      text('Unterschied bei gleichem Preis', 85, 527, 54, 560, ink);
    });
    scene(
      t,
      2.46,
      12.63,
      () => {
        for (let i = 0; i < 3; i++) {
          const v = a[i],
            start = 2.58 + i * 2.08,
            y = 624 + 222 * i;
          if (t < start) {
            text(v.no + '.', 82, y, 51, 640, '#8e7963', 88);
            text(districts[v.no - 1], 174, y, 55, 610, '#75614e', 540);
            box(84, y + 26, 837, 106, '#ecdcc4', 9);
            text('? m²', 111, y + 101, 62, 630, '#75614e', 450);
            continue;
          }
          const frac = ease((t - start) / 0.74);
          const col = i === 2 ? red : green;
          const w = (837 * v.area) / a[2].area;
          reveal(
            t,
            2.46,
            () => {
              text(v.no + '.', 82, y, 51, 700, red, 88);
              text(districts[v.no - 1], 174, y, 55, 641, ink, 540);
              text(n(v.rooms) + ' Zi.', 922, y, 46, 560, '#635042', 148, 'right');
            },
            24,
          );
          const wBar = Math.max(1, w * frac);
          box(84, y + 26, 837, 106, '#ecdcc4', 9);
          box(84, y + 26, wBar, 106, col, 9);
          if (w > 310) {
            reveal(t, start + 0.18, () => text(n(v.area) + ' m²', 111, y + 103, 70, 710, ivory, w - 46), 0, -20);
          } else {
            reveal(t, start + 0.18, () => text(n(v.area) + ' m²', 109 + w, y + 104, 65, 710, col, 430), 0, -15);
          }
        }
        text('Drei einzelne Inserate in Wien', 84, 1271, 35, 490, '#634931', 840);
      },
      20,
    );
    scene(t, 12.63, 16, () => {
      text('Wo würdest du', 82, 451, 117, 709, ink);
      text('einziehen?', 80, 600, 147, 735, red, 825);
      accent(88, 635, 523, ease((t - 12.72) / 0.43), red);
      a.forEach((v, i) => {
        const x = 85 + 275 * i;
        reveal(
          t,
          12.84 + i * 0.12,
          () => {
            box(x, 729, 243, 142, i === 2 ? red : green, 18);
            text(v.no + '.', x + 121, 836, 103, 726, ivory, 201, 'center');
          },
          62,
        );
      });
      reveal(t, 13.5, () => text('Was gibt für dich den Ausschlag?', 88, 982, 51, 552, ink, 838), 30);
    });
  }
  function clock(cx, cy, r, time, sweep, spin = 0) {
    push(
      cx,
      cy,
      () => {
        disc(0, 0, r + 10, dark);
        disc(0, 0, r + 4, gold);
        disc(0, 0, r - 9, dark);
        disc(0, 0, r - 17, ivory);
        if (sweep > 0) {
          C.beginPath();
          C.moveTo(0, 0);
          C.arc(0, 0, r - 17, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * clamp(sweep));
          C.closePath();
          C.fillStyle = '#ffae73';
          C.fill();
        }
        for (let i = 0; i < 60; i++) {
          const l = i % 5 === 0 ? 26 : 11;
          push(0, 0, () => line(0, 20 - r, 0, 20 - r + l, dark, i % 5 === 0 ? 6 : 2), 1, (i * Math.PI) / 30);
        }
        C.save();
        C.lineCap = 'round';
        push(0, 0, () => line(0, 9, 0, -r * 0.45, dark, 15), 1, (time * Math.PI) / 360);
        push(0, 0, () => line(0, 15, 0, -r * 0.67, red, 10), 1, (time * Math.PI) / 30);
        C.restore();
        disc(0, 0, 14, dark);
        disc(0, 0, 5, gold);
      },
      1,
      spin,
    );
  }
  function stopIcon(x, y, isHome) {
    push(x, y, () => {
      disc(0, 0, 91, ivory);
      if (isHome) {
        box(-40, -10, 80, 54, dark);
        box(17, -39, 14, 30, dark);
        C.fillStyle = red;
        C.fill(new Path2D('M-55 -6L0 -54 55 -6Z'));
        box(-10, 11, 20, 34, ivory);
        box(-29, 4, 12, 13, gold);
        box(19, 4, 12, 13, gold);
      } else {
        box(-37, -48, 66, 92, dark);
        box(32, -19, 18, 63, red);
        for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) box(-29 + k * 18, -39 + j * 21, 12, 12, ivory);
        box(-12, 23, 16, 21, gold);
      }
    });
  }
  function commute(t, d) {
    const total = d.minutes * 2 * d.days,
      perDay = 2 * d.minutes;
    for (let i = 1; i < 72; i++) {
      const x = (i * 157 + i * i * 41) % 1071,
        y = 12 + ((221 * i) % 1573);
      disc(x, y, (i % 7 === 0 ? 3.5 : 1.75) + Math.sin(t * 2 + i) * 0.94, i % 4 === 0 ? '#668080' : '#36525f');
    }
    City.skyline(C, t, false, 0.53 + 0.44 * motion(t, 2.38, 3.45) - 0.4 * motion(t, 12.35, 13.26));
    mark(t, d, false);
    scene(t, 0, 2.86, () => {
      text(d.extra, 81, 431, 119, 700, ivory, 840);
      text('+' + d.minutes + ' Min.', 78, 628, 190, 774, gold);
      text('pro Richtung.', 82, 756, 121, 700, ivory, 825);
      reveal(
        t,
        0.13,
        () => {
          clock(
            307,
            1005,
            174,
            480 + d.minutes * motion(t, 0, 2.28),
            (d.minutes > 60 ? (d.minutes % 60) / 60 : d.minutes / 60) * motion(t, 0, 2.28),
          );
        },
        24,
      );
      reveal(
        t,
        0.55,
        () => {
          text('Wie viel Zeit', 550, 984, 58, 616, sage, 385);
          text('ist das pro', 550, 1051, 58, 616, sage, 380);
          text('Woche?', 550, 1118, 58, 616, sage, 380);
        },
        27,
      );
    });
    scene(t, 2.86, 6.1, () => {
      text('Hin und zurück', 82, 437, 119, 735, ivory);
      const x = 225,
        y = 689,
        dx = 535;
      const forward = motion(t, 3.04, 3.84),
        back = motion(t, 4.14, 4.94);
      C.save();
      C.setLineDash([12, 12]);
      line(x, y - 38, x + dx, y - 38, sage, 5);
      line(x, y + 38, x + dx, y + 38, sage, 5);
      C.restore();
      line(x, y - 38, x + dx * forward, y - 38, gold, 9);
      line(x + dx, y + 38, x + dx * (1 - back), y + 38, gold, 9);
      stopIcon(x, y, true);
      stopIcon(x + dx, y, false);
      const dot = (px, py, dir) => {
        disc(px, py, 30, brick);
        const a = px - dir * 2;
        line(a - 11 * dir, py, a + 11 * dir, py, ivory, 5);
        line(a + 11 * dir, py, a, py - 11, ivory, 5);
        line(a + 11 * dir, py, a, py + 11, ivory, 5);
      };
      dot(x + 100 + 335 * forward, y - 38, 1);
      if (t >= 4.07) dot(x + dx - 100 - 335 * back, y + 38, -1);
      text(d.minutes + ' Min.', 492, 598, 47, 670, gold, 248, 'center');
      reveal(t, 4.07, () => text(d.minutes + ' Min.', 492, 821, 47, 670, gold, 248, 'center'), 20);
      reveal(
        t,
        4.78,
        () => {
          text(perDay + ' Min.', 80, 1056, 172, 751, gold);
          text('mehr pro Bürotag', 86, 1154, 72, 540, ivory, 821);
        },
        65,
      );
    });
    scene(t, 6.1, 9.68, () => {
      const days = d.days;
      text(days === 1 ? '1 Bürotag' : days + ' Bürotage', 82, 454, 144, 714, ivory);
      text('pro Woche', 85, 558, 93, 540, sage);
      const gap = 12,
        width = (830 - gap * (days - 1)) / days;
      let amount = 0;
      for (let i = 0; i < days; i++) {
        const x = 86 + i * (width + gap),
          v = ease((t - 6.47 - i * (1.68 / days)) / 0.285);
        if (v > 0.42) amount++;
        box(x, 665, width, 198, '#2b4a51', 14);
        if (v > 0)
          push(
            x,
            665 + 31 * (1 - v),
            () => {
              box(0, 0, width, 198, ivory, 14);
              box(0, 0, width, 62, brick, 14);
              box(0, 41, width, 23, brick);
              for (const m of [0.27, 0.73]) box(m * width - 6, -10, 12, 29, dark, 5);
              text('Tag ' + (i + 1), width / 2, 48, 31, 650, ivory, width - 19, 'center');
              text(n(perDay), width / 2, 142, 69, 748, dark, width - 14, 'center');
              text('Min.', width / 2, 179, 30, 620, dark, width - 14, 'center');
            },
            1,
            0,
            v,
          );
      }
      if (amount) text(n(perDay * amount) + ' Min.', 80, 1085, 156, 738, gold);
      if (amount === days) reveal(t, 8.35, () => text('zusätzlich unterwegs', 84, 1180, 72, 525, ivory, 800), 24);
    });
    scene(t, 9.68, 12.93, () => {
      text('Das sind', 84, 417, 100, 620, ivory);
      text(hr(total), 82, 602, 174, 753, gold, 838);
      text('jede Woche.', 84, 727, 99, 637, ivory);
      const s = motion(t, 9.76, 11.38);
      clock(460, 1040, 218, total * s, (total % 720) / 720);
    });
    scene(t, 12.93, 16, () => {
      text(hr(total), 80, 459, 175, 765, gold);
      text('pro Woche für', 83, 616, 118, 686, ivory);
      text(forDeal(d.extra) + '?', 83, 751, 128, 726, ivory);
      accent(90, 795, 514, ease((t - 13.07) / 0.45), brick);
      reveal(t, 13.42, () => tag('Würdest du umziehen?', 85, 978, gold, dark, -0.025), 42);
    });
  }
  function render(canvas, data, t) {
    C = canvas.getContext('2d', { alpha: false });
    C.save();
    C.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    const day = data.mode === 'flat';
    C.fillStyle = day ? paper : dark;
    C.fillRect(0, 0, W, H);
    C.imageSmoothingQuality = 'high';
    day ? apartment(t, data) : commute(t, data);
    City.grain(C);
    C.restore();
  }
  return { render, W, H, FPS, seconds };
})();
