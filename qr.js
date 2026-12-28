/* 發票 QR 碼：先找到碼在哪裡，再一顆一顆裁出來讀（選了照片才載入）

   電子發票的左右兩顆 QR 並排，jsQR 一次只認一顆，把整張照片丟給它常常兩顆混在一起、一顆都讀不到。
   這裡先找每顆碼三個角的定位框（黑白黑白黑＝1:1:3:1:1），三個一組算出位置和角度，
   轉正、去掉旁邊的東西之後再交給 jsQR。找不到定位框就是沒有 QR，不用白等，直接請 AI 看照片。 */
'use strict';

const InvoiceQr = (() => {
  /** 黑白化（1＝黑）：跟附近的平均亮度比，紙張一邊亮一邊暗也分得出來 */
  function binarize(gray, w, h) {
    const W = w + 1;
    const sums = new Uint32Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += gray[y * w + x];
        sums[(y + 1) * W + x + 1] = sums[y * W + x + 1] + row;
      }
    }
    const r = Math.max(8, Math.round(Math.max(w, h) / 45));
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r) * W;
      const y1 = Math.min(h, y + r + 1) * W;
      const rows = (y1 - y0) / W;
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(w, x + r + 1);
        const total = sums[y1 + x1] - sums[y1 + x0] - sums[y0 + x1] + sums[y0 + x0];
        out[y * w + x] = gray[y * w + x] * rows * (x1 - x0) < total * 0.88 ? 1 : 0;
      }
    }
    return out;
  }

  /** 五段長度像不像 1:1:3:1:1；像的話回傳一格多寬 */
  function unitOf(a, b, c, d, e) {
    if (c < a || c < e || c < b) return 0; // 絕大多數的段落第一步就排除
    const m = (a + b + c + d + e) / 7;
    if (m < 1.2) return 0;
    const t = Math.max(m * 0.55, 1.1); // 碼很小的時候，差一個像素就差很多
    return Math.abs(a - m) < t && Math.abs(b - m) < t && Math.abs(c - 3 * m) < 1.6 * t && Math.abs(d - m) < t && Math.abs(e - m) < t ? m : 0;
  }

  /** 從黑心往兩邊量，確認這個方向也是 1:1:3:1:1（step＝1 往右、＝w 往下） */
  function crossCheck(bits, start, step, back, ahead, limit) {
    const run = (at, dir, room, want, max) => {
      let n = 0;
      while (n < room && n <= max && bits[at + dir * n] === want) n++;
      return n;
    };
    if (!bits[start]) return null;
    const side = (dir, room) => {
      const c = run(start + dir, dir, room, 1, limit * 3);
      const b = run(start + dir * (1 + c), dir, room - c, 0, limit);
      const a = run(start + dir * (1 + c + b), dir, room - c - b, 1, limit);
      return [c, b, a];
    };
    const [c1, b1, a1] = side(-step, back);
    const [c2, b2, a2] = side(step, ahead);
    const unit = unitOf(a1, b1, c1 + 1 + c2, b2, a2);
    return unit ? { unit, shift: (c2 - c1) / 2 } : null;
  }

  /** 照片裡所有的定位框：中心點與一格的大小 */
  function finders(bits, w, h) {
    const list = [];
    const add = (x, y, unit) => {
      const near = list.find((p) => Math.abs(p.x - x) < 3 * unit && Math.abs(p.y - y) < 3 * unit && p.unit < unit * 1.8 && unit < p.unit * 1.8);
      if (!near) return list.push({ x, y, unit, n: 1 });
      near.x += (x - near.x) / ++near.n;
      near.y += (y - near.y) / near.n;
      near.unit += (unit - near.unit) / near.n;
    };
    for (let y = 1; y < h - 1; y += 2) {
      const row = y * w;
      let [a, b, c, d] = [0, 0, 0, 0]; // 前四段的長度（黑白黑白），加上剛結束的這段黑的
      let from = 0;
      for (let x = 1; x <= w; x++) {
        if (x < w && bits[row + x] === bits[row + x - 1]) continue;
        const e = x - from;
        const unit = bits[row + x - 1] ? unitOf(a, b, c, d, e) : 0;
        if (unit) {
          const cx = Math.round(x - e - d - c / 2 - 0.5);
          const v = crossCheck(bits, row + cx, w, y, h - 1 - y, unit * 2.2);
          if (v && v.unit < unit * 1.6 && unit < v.unit * 1.6) {
            const cy = Math.round(y + v.shift);
            const again = crossCheck(bits, cy * w + cx, 1, cx, w - 1 - cx, unit * 2.2);
            if (again) add(cx + again.shift, y + v.shift, (again.unit + v.unit) / 2);
          }
        }
        a = b;
        b = c;
        c = d;
        d = e;
        from = x;
      }
    }
    return list;
  }

  /** 三個定位框湊成一顆碼：兩邊等長、夾角 90 度、格子一樣大。越像越先挑，用過的不再用 */
  function pair(points) {
    const list = points.sort((a, b) => b.n - a.n).slice(0, 24);
    const groups = [];
    for (const a of list)
      for (let j = 0; j < list.length; j++)
        for (let k = j + 1; k < list.length; k++) {
          const [b, c] = [list[j], list[k]];
          if (b === a || c === a) continue;
          const units = [a.unit, b.unit, c.unit];
          const unit = (a.unit + b.unit + c.unit) / 3;
          const spread = Math.max(...units) / Math.min(...units);
          if (spread > 1.6) continue;
          const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y];
          const [lu, lv] = [Math.hypot(ux, uy), Math.hypot(vx, vy)];
          const ratio = Math.max(lu, lv) / Math.min(lu, lv);
          const cos = Math.abs((ux * vx + uy * vy) / (lu * lv));
          const span = (lu + lv) / 2 / unit; // 兩個定位框中心隔幾格：21 格的碼是 14，越大的碼越多
          if (ratio > 1.3 || cos > 0.28 || span < 12 || span > 80) continue;
          const flip = ux * vy - uy * vx < 0;
          groups.push({ a, b: flip ? c : b, c: flip ? b : c, span, score: (ratio - 1) * 2 + cos * 2 + (spread - 1) });
        }
    const used = new Set();
    return groups
      .sort((x, y) => x.score - y.score)
      .filter((g) => {
        if ([g.a, g.b, g.c].some((p) => used.has(p))) return false;
        [g.a, g.b, g.c].forEach((p) => used.add(p));
        return true;
      });
  }

  /** 灰階照片 → 每一顆 QR 三個角的位置（左上、右上、左下）和一邊有幾格；hints 是看到幾個像定位框的東西 */
  function locate(gray, w, h) {
    const points = finders(binarize(gray, w, h), w, h);
    const codes = pair(points).map(({ a, b, c, span }) => ({ a, b, c, dim: Math.min(177, Math.max(21, Math.round((span - 10) / 4) * 4 + 17)) }));
    return { codes, hints: points.length };
  }

  /** 把一顆碼轉正裁成正方形的座標轉換（四周留 4 格白邊），每格 px 像素。參數順序同 canvas.setTransform */
  function cropOf({ a, b, c, dim }, px) {
    const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y];
    const k = ((dim - 7) * px) / (ux * vy - uy * vx);
    const [m11, m12, m21, m22] = [k * vy, -k * uy, -k * vx, k * ux];
    const at = 7.5 * px; // 左上定位框的中心：白邊 4 格＋3.5 格
    return { size: Math.round((dim + 8) * px), matrix: [m11, m12, m21, m22, at - m11 * a.x - m21 * a.y, at - m12 * a.x - m22 * a.y] };
  }

  const isRight = (b) => b[0] === 42 && b[1] === 42; // 「**」開頭是右碼（品項），左碼有金額、日期、發票號碼

  /**
   * 依序讀每一顆碼。crop(matrix, size) 由呼叫端提供，回傳裁好的 RGBA。
   * 左碼就夠記帳了；兩顆都有，品項才完整。
   */
  function decode(codes, crop, scan) {
    let left = null;
    let right = null;
    for (const code of codes.slice(0, 5)) {
      for (const px of [4, 6, 3]) {
        const { size, matrix } = cropOf(code, px);
        const bytes = scan(crop(matrix, size), size, size, { inversionAttempts: 'dontInvert' })?.binaryData;
        if (!bytes?.length) continue;
        if (isRight(bytes)) right ??= bytes;
        else if (bytes.length >= 77) left ??= bytes;
        break;
      }
      if (left && right) break;
    }
    return left ? { left, right } : null;
  }

  /** 照片裡的發票：{ left, right } 或 null */
  function find(img) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const draw = (matrix, w, h) => {
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.setTransform(...matrix);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, w, h).data;
    };
    // 發票只佔畫面兩三成時，縮小就糊了：第一輪沒讀到再用接近原圖的大小找一次
    for (const max of [2000, 3600]) {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const [w, h] = [Math.round(img.width * scale), Math.round(img.height * scale)];
      const rgba = draw([scale, 0, 0, scale, 0, 0], w, h);
      const gray = new Uint8Array(w * h);
      for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
      const up = (p) => ({ x: p.x / scale, y: p.y / scale });
      const { codes, hints } = locate(gray, w, h);
      const real = codes.map((c) => ({ a: up(c.a), b: up(c.b), c: up(c.c), dim: c.dim }));
      const got = decode(real, (matrix, size) => draw(matrix, size, size), window.jsQR);
      if (got || scale === 1 || !hints) return got; // 一個定位框的影子都沒有：不是電子發票
    }
    return null;
  }

  return { locate, decode, cropOf, find };
})();
if (typeof module === 'object') module.exports = InvoiceQr;
