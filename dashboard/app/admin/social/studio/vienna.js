/* Immo-Wien. Original vector scenery, measured in 1080 x 1920 canvas units. */
export const City = (() => {
  const ink = '#201f1b',
    cream = '#fff5d8',
    dark = '#132d37',
    red = '#d63121',
    gold = '#ffd065',
    teal = '#225451',
    shade = '#9c462f',
    twopi = Math.PI * 2;
  let c;
  const rect = (x, y, w, h, col, r = 0) => {
    c.fillStyle = col;
    if (r) {
      c.beginPath();
      c.roundRect(x, y, w, h, r);
      c.fill();
    } else c.fillRect(x, y, w, h);
  };
  const shape = (coords, col, stroke, width = 1) => {
    c.beginPath();
    c.moveTo(coords[0], coords[1]);
    for (let i = 2; i < coords.length; i += 2) c.lineTo(coords[i], coords[i + 1]);
    if (col) {
      c.closePath();
      c.fillStyle = col;
      c.fill();
    }
    if (stroke) {
      c.lineWidth = width;
      c.strokeStyle = stroke;
      c.stroke();
    }
  };
  const line = (x, y, X, Y, col, w = 2) => shape([x, y, X, Y], null, col, w);
  const circle = (x, y, r, col, stroke, w = 2) => {
    c.beginPath();
    c.arc(x, y, r, 0, twopi);
    if (col) {
      c.fillStyle = col;
      c.fill();
    }
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = w;
      c.stroke();
    }
  };
  const group = (x, y, f, scale = 1, angle = 0) => {
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    c.rotate(angle);
    f();
    c.restore();
  };
  const resource = (w, h, draw, s = 1) => {
    const a = document.createElement('canvas'),
      old = c;
    a.width = w * s;
    a.height = h * s;
    c = a.getContext('2d');
    c.scale(s, s);
    draw();
    c = old;
    return a;
  };
  const label = (s, x, y, px, color, weight = 760) => {
    c.font = weight + ' ' + px + 'px "Outfit Variable"';
    c.fillStyle = color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(s, x, y);
  };
  const art = {};
  let texture;
  function windows(x, y, w, h, n, day, trim, base, f) {
    const glass = day ? (n % 6 === 0 ? '#377276' : dark) : n % 3 === 0 ? dark : n % 4 === 0 ? '#d6794a' : '#ffd171';
    rect(x - 4, y - 5, w + 8, h + 9, trim);
    rect(x, y, w, h, glass);
    shape([x, y, x + w, y, x, y + h * 0.63], day ? '#ffffff20' : '#311e3329');
    rect(x + w * 0.45, y, 3, h, base);
    rect(x, y + h * 0.32, w, 3, base);
    rect(x - 8, y + h, w + 16, 4, trim);
    if (f === 2) {
      rect(x - 9, y + h + 4, w + 18, 5, ink);
      for (let z = -6; z < w + 9; z += 7) rect(x + z, y + h - 14, 2, 18, ink);
      rect(x - 9, y + h - 16, w + 18, 2, ink);
    }
    if (n % 7 === 1) {
      rect(x - 4, y + h - 3, w + 5, 7, shade);
      for (let k = 0; k < 4; k++) circle(x + k * 7, y + h - 5 - 3 * (k % 2), 5, day ? teal : dark);
    }
  }
  function building(x, base, wd, levels, n, day) {
    group(x, base, () => {
      const type = n % 5,
        cols = Math.floor(wd / 57),
        col = wd / cols,
        wall = (
          day
            ? ['#eec18a', '#de875c', '#fce2ad', '#e6a14c', '#fcaa79']
            : ['#3c6470', '#b86146', '#bc8555', '#6a7f7b', '#8c4840']
        )[type];
      const roof = day ? '#292927' : '#0e242f',
        trim = day ? (type === 2 ? '#cb854d' : cream) : type === 2 ? '#805043' : '#dda064';
      const top = -(81 + levels * 81);
      rect(0, top, wd, 12 - top, wall);
      for (let k = 0; k < 2; k++) {
        const a = 26 + k * (wd - 78);
        rect(a, top - 66, 18, 48, wall);
        rect(a - 4, top - 67, 26, 6, roof);
      }
      shape([0, top + 2, 19, top - 44, wd - 24, top - 44, wd, top + 2], roof);
      for (let k = 0; k < cols; k++) {
        let a = col * (k + 0.5);
        shape([a - 13, top - 7, a - 13, top - 28, a, top - 38, a + 13, top - 28, a + 13, top - 7], trim);
        rect(a - 7, top - 26, 15, 19, day ? dark : gold);
        rect(a, top - 26, 2, 20, wall);
      }
      if (type === 1 || type === 4) {
        const mid = wd / 2;
        rect(mid - 43, top - 35, 86, 42, wall);
        c.fillStyle = day ? teal : roof;
        c.beginPath();
        c.moveTo(mid - 51, top - 36);
        c.bezierCurveTo(mid - 51, top - 79, mid - 6, top - 73, mid, top - 126);
        c.bezierCurveTo(mid + 5, top - 75, mid + 51, top - 79, mid + 51, top - 36);
        c.fill();
        rect(mid - 2, top - 146, 4, 27, roof);
        circle(mid, top - 134, 7, gold);
        for (let i = -1; i <= 1; i++) rect(mid + i * 21 - 5, top - 30, 11, 25, roof, 5);
      } else if (type === 3) {
        shape([wd * 0.22, top + 3, wd / 2, top - 55, wd * 0.78, top + 3], trim, roof, 5);
        circle(wd / 2, top - 19, 9, shade);
      }
      rect(-2, top, wd + 4, 7, roof);
      rect(0, top + 7, wd, 7, trim);
      for (let row = 0; row < levels; row++) {
        const y = top + 35 + row * 81;
        rect(0, y + 51, wd, 3, trim);
        if (row % 2) rect(0, y + 54, wd, 3, '#20151514');
        for (let k = 0; k < cols; k++) {
          let cx = (k + 0.5) * col;
          if (!row && type !== 1) shape([cx - 21, y - 8, cx, y - 18, cx + 21, y - 8], trim);
          windows(cx - 13, y, 26, 42, 17 * n + 5 * row + k, day, trim, wall, k % 2 === 0 && type % 2 === 1 ? 2 : 0);
        }
      }
      rect(0, -75, wd, 77, trim);
      rect(0, -80, wd, 7, roof);
      for (let i = 0; i < cols; i++) {
        const cx = (i + 0.5) * col;
        rect(cx - 22, -68, 44, 86, wall, 22);
        rect(cx - 18, -64, 36, 82, day ? teal : i % 2 ? dark : '#ffb464', 18);
        rect(cx - 18, -38, 37, 4, trim);
        rect(cx - 2, -38, 4, 44, trim);
      }
      if (type === 2 || type === 0) {
        const a = wd - 22;
        rect(10, -81, a, 22, day ? teal : '#152a36');
        label(type === 2 ? 'K A F F E E' : 'B Ä C K E R E I', wd / 2, -70, 13, cream);
        for (let j = 0; j < 12; j++) rect(10 + (a / 12) * j, -59, a / 12 + 0.5, 17, j % 2 ? cream : red, 3);
      }
      rect(wd - 7, top + 6, 7, -top - 6, '#281a1c24');
    });
  }
  function front(day) {
    for (let f = 0; f < 3; f++) {
      const x = f * 1640;
      let xx = x;
      [260, 210, 210, 265, 215, 250, 230].forEach((w, i) => {
        building(xx, 640, w, [4, 3, 2, 3, 4, 3, 4][i], i, day);
        xx += w;
      });
    }
  }
  function horizon(day) {
    const color = day ? '#dfa56a' : '#2e5660';
    for (let i = 0; i < 45; i++) {
      const x = i * 59,
        top = 445 + ((i * 187) % 113);
      rect(x, top, 61, 660 - top, color);
      shape([x, top + 1, x + 27, top - 27, x + 60, top + 1], color);
      for (let k = 0; k < 4; k++) rect(x + 8 + k * 13, top + 13, 5, 14, day ? '#be7a4f' : '#a78459');
    }
    for (const x of [365, 1700]) {
      group(x, 465, () => {
        const base = day ? '#ce8058' : '#233e4f';
        rect(-37, -130, 74, 191, base);
        rect(-47, -144, 94, 15, base);
        shape([-43, -144, 0, -329, 43, -144], base);
        rect(-2, -355, 4, 31, base);
        circle(0, -335, 5, base);
        for (const a of [-35, 35]) {
          shape([a - 9, -131, a, -213, a + 9, -131], base);
          rect(a - 7, -135, 14, 120, base);
        }
        circle(0, -88, 18, day ? cream : gold);
        line(0, -88, 6, -96, base, 3);
        line(0, -88, -9, -90, base, 3);
      });
    }
  }
  function wheel(x, y, t, day) {
    group(x, y, () => {
      const col = day ? '#873c2c' : '#d8955e',
        rad = 158;
      circle(0, 0, rad, null, col, 5);
      circle(0, 0, rad - 13, null, col, 3);
      for (let i = 0; i < 15; i++) {
        const a = (twopi * i) / 15 + t * 0.085,
          xx = rad * Math.cos(a),
          yy = rad * Math.sin(a);
        line(0, 0, xx, yy, col, 1.8);
        line(xx, yy, (rad - 13) * Math.cos(a + 0.215), (rad - 13) * Math.sin(a + 0.215), col, 2);
        group(xx, yy, () => {
          rect(-15, -4, 30, 22, red, 2);
          rect(-16, -7, 32, 5, ink);
          rect(-13, -1, 26, 9, day ? cream : gold);
          rect(-6, -1, 3, 9, red);
          rect(3, -1, 3, 9, red);
        });
      }
      for (const i of [-1, 1]) {
        line(0, 0, i * 103, 282, col, 10);
        line(0, 0, i * 75, 282, col, 6);
      }
      circle(0, 0, 17, col);
      circle(0, 0, 6, cream);
    });
  }
  function drawTram(day) {
    const glass = day ? '#1e464e' : '#fabc63';
    for (const start of [0, 355]) {
      group(start, 6, () => {
        rect(21, 105, 297, 18, ink, 8);
        for (let j of [47, 99, 240, 290]) {
          circle(j, 120, 12, ink);
          circle(j, 120, 6, '#a08d74');
        }
        rect(20, -6, 299, 14, teal, 3);
        rect(2, 0, 338, 115, '#b0211a', 16);
        rect(3, 3, 337, 100, red, 14);
        rect(2, 10, 338, 59, cream, 6);
        rect(2, 77, 338, 5, cream);
        rect(4, 99, 334, 6, '#912018', 2);
        for (let j = 0; j < 8; j++) {
          const x = 9 + 41 * j;
          rect(x, 16, 36, 46, glass, 4);
          if (day) shape([x + 2, 18, x + 33, 18, x + 2, 53], '#528083');
          if ([1, 4, 5, 7].includes(j)) {
            circle(x + 18, 41, 7, day ? '#102b30' : '#6d422d');
            rect(x + 9, 48, 19, 14, day ? '#102b30' : '#6d422d', 5);
          }
          rect(x, 26, 36, 2, day ? '#102b30' : ink);
          if (j === 0 || j === 6) {
            rect(x, 64, 36, 37, glass);
            rect(x + 15, 16, 5, 85, cream);
          }
        }
        rect(106, 86, 110, 10, '#9b251c', 2);
        circle(7, 95, 5, '#ffb559');
        circle(334, 95, 6, '#ffebac');
      });
    }
    rect(340, 22, 17, 84, '#584737', 4);
    for (let j = 343; j < 357; j += 5) rect(j, 22, 2, 84, ink);
  }
  function clouds(x, y, w, col) {
    group(
      x,
      y,
      () => {
        rect(-80, -13, 161, 20, col, 9);
        circle(-33, -17, 24, col);
        circle(-7, -27, 33, col);
        circle(23, -17, 20, col);
        circle(50, -11, 15, col);
        rect(-110, 0, 66, 7, col, 4);
      },
      w,
    );
  }
  function bird(x, y, s, t, color) {
    group(
      x,
      y,
      () => {
        const h = 12 * Math.sin(t * 5 + x * 0.001);
        c.beginPath();
        c.moveTo(-26, -6 + h);
        c.quadraticCurveTo(-11, -9, 0, 4);
        c.quadraticCurveTo(13, -9, 26, -9 + h);
        c.quadraticCurveTo(13, -1, 0, 10);
        c.quadraticCurveTo(-8, -2, -26, -6 + h);
        c.fillStyle = color;
        c.fill();
      },
      s,
      -0.11,
    );
  }
  function init(day) {
    const k = day ? 1 : 0;
    if (!art[k])
      art[k] = {
        houses: resource(3280, 644, () => front(day)),
        back: resource(2460, 660, () => horizon(day)),
        tram: resource(701, 141, () => drawTram(day), 2),
      };
    if (!texture) {
      let seed = 1150;
      texture = resource(256, 256, () => {
        const im = c.createImageData(256, 256);
        for (let i = 0; i < im.data.length; i += 4) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          im.data[i] = im.data[i + 1] = im.data[i + 2] = seed & 1 ? 240 : 30;
          im.data[i + 3] = (seed >>> 27) >>> 1;
        }
        c.putImageData(im, 0, 0);
      });
    }
    return art[k];
  }
  function skyline(ctx, t, day, amount) {
    c = ctx;
    const images = init(day),
      col = day ? ink : '#0c232b';
    const bottom = 1932,
      scale = 1.07 - amount * 0.27;
    // A slow pull back brings space for the figures. Different depths move independently.
    group(
      540,
      bottom,
      () => {
        c.translate(-540, 0);
        const sunX = 680 - 50 * Math.cos(t * 0.32),
          sunY = -596 + amount * 52 + 12 * Math.sin(t * 0.4) - (day ? 0 : 100);
        circle(sunX, sunY, day ? 221 : 164, day ? '#ec4d2a' : '#ffd384');
        if (!day) circle(sunX - 64, sunY - 59, 154, dark);
        for (let j = 0; j < 4; j++)
          clouds(
            -160 + ((520 * j + t * 13 + 165) % 2100),
            -661 + 92 * (j % 3),
            0.85 + 0.22 * (j % 3),
            day ? '#f4dfbb' : '#254553',
          );
        c.drawImage(images.back, -230 - ((t * 12) % 600), -842);
        wheel(238 - t * 6, -619, t, day);
        if (day) {
          c.save();
          c.globalAlpha = Math.max(0, 1 - amount * 3);
          for (let j = 0; j < 5; j++)
            bird(205 + 47 * j + t * 21, -782 - 25 * (j % 3) + 9 * Math.sin(t + j), 0.67 + 0.1 * (j % 4), t + j * 0.72, col);
          c.restore();
        }
        c.drawImage(images.houses, -225 - ((t * 72) % 1640), -834);
        rect(-500, -198, 2130, 250, day ? '#db995b' : '#98644d');
        rect(-500, -198, 2200, 7, col);
        rect(-500, -185, 2200, 19, day ? '#ffe9b8' : '#be9878');
        rect(-500, -57, 2300, 78, day ? '#63483b' : '#10202b');
        rect(-500, -62, 2240, 8, col);
        rect(-500, -52, 2300, 6, '#b6967b');
        rect(-500, -22, 2300, 6, '#b6967b');
        const wireX = -383 - ((t * 81) % 828),
          wireY = (x) => {
            const f = ((x - wireX) % 828) / 828;
            return -330 + 82 * f * (1 - f);
          };
        for (let i = 0; i < 4; i++) {
          const x = wireX + i * 828;
          const H = -248;
          rect(x - 4, H - 93, 9, 178, col);
          rect(x - 10, H + 39, 20, 44, col, 3);
          circle(x, H - 98, 7, col);
          shape([x, H - 68, x + 40, H - 92, x + 65, H - 92], null, col, 4);
          rect(x + 37, H - 93, 37, 10, col, 4);
          rect(x + 42, H - 83, 27, 6, cream);
          c.beginPath();
          c.moveTo(x, H - 82);
          c.quadraticCurveTo(x + 414, H - 41, x + 828, H - 82);
          c.lineWidth = 2.6;
          c.strokeStyle = col;
          c.stroke();
        }
        const tx = -48 + 27 * t + 64 * Math.sin(t * 0.54);
        group(tx, -196 + Math.sin(7 * t) * 0.48, () => {
          for (const xx of [145, 500]) {
            const end = wireY(tx + xx + 33) + 196 - Math.sin(7 * t) * 0.48;
            shape([xx, 0, xx + 76, end / 2, xx + 33, end, xx + 12, end, xx + 54, end], null, col, 4);
          }
          c.drawImage(images.tram, 0, 0, 701, 141);
          if (!day) {
            const g = c.createRadialGradient(690, 100, 2, 690, 100, 89);
            g.addColorStop(0, '#ffecabbe');
            g.addColorStop(1, '#ffde7500');
            rect(595, 10, 190, 180, g);
          }
        });
        for (let i = -1; i < 4; i++) {
          let x = i * 1015 + 930 - ((t * 143) % 1015);
          group(x, -88, () => {
            rect(-8, -110, 16, 192, col);
            circle(-14, -112, 41, day ? teal : dark);
            circle(15, -130, 39, day ? '#245e5b' : dark);
            circle(2, -172, 42, day ? '#336f63' : '#183c43');
            shape([-18, -125, 0, -93, 22, -139], null, col, 5);
            line(0, -162, 0, -38, col, 5);
          });
        }
      },
      scale,
    );
  }
  function grain(ctx) {
    const p = ctx.createPattern(texture, 'repeat');
    ctx.globalAlpha = 0.38;
    ctx.fillStyle = p;
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.globalAlpha = 1;
  }
  return { skyline, grain };
})();
