// 見た目の確認用ビューアーの操作パネル。項目の表から DOM を作る (docs/design-viewer.md の4章)。
//
// 項目 (kind ごと):
//   section  { label, open?, items: [...] }        折りたためる見出し
//   range    { label, get, set, min, max, step?, log?, unit?, digits? }  スライダーと数の欄
//   select   { label, get, set, options: [[値, 表示], ...] }
//   check    { label, get, set }
//   color    { label, get, set }                   [r, g, b] (0..1)
//   vec3     { label, get, set, step?, digits? }   [x, y, z] を3つの数の欄で
//   button   { label, onClick }
//   note     { text }                              説明の文
// get() は今の値を返し、set(v) は値を入れる。値を変えると onChange(item) を呼ぶ。

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** 数を表示用に丸める。 */
function fmt(v, digits) {
  if (!Number.isFinite(v)) return '';
  if (digits !== undefined) return v.toFixed(digits);
  const a = Math.abs(v);
  if (a >= 1e5 || (a > 0 && a < 1e-3)) return v.toPrecision(4);
  return String(Math.round(v * 1000) / 1000);
}

/** スライダー (0..1000) の位置と値の変換。log なら対数の目盛り。 */
function toSlider(it, v) {
  if (it.log) return (1000 * Math.log(Math.max(v, it.min) / it.min)) / Math.log(it.max / it.min);
  return (1000 * (v - it.min)) / (it.max - it.min);
}
function fromSlider(it, s) {
  let v = it.log ? it.min * Math.pow(it.max / it.min, s / 1000) : it.min + ((it.max - it.min) * s) / 1000;
  if (it.step) v = Math.round(v / it.step) * it.step;
  return v;
}

/** 見出しごとの開き具合 (パネルを作り直しても保つ)。 */
const openState = new Map();

const hex = (c) => '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
const unhex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/**
 * 項目の表からパネルを作り、container の中身を置き換える。
 * @returns refresh(): すべての項目の表示を get() の値に合わせ直す
 */
export function buildPanel(container, items, onChange) {
  const scroller = container.parentElement;
  const scroll = scroller ? scroller.scrollTop : 0;
  container.replaceChildren();
  const refreshers = [];
  const add = (parent, it) => {
    if (it.kind === 'section') {
      const d = el('details', 'sec');
      d.open = openState.has(it.label) ? openState.get(it.label) : it.open !== false;
      d.addEventListener('toggle', () => openState.set(it.label, d.open));
      d.appendChild(el('summary', null, it.label));
      for (const c of it.items.filter(Boolean)) add(d, c);
      parent.appendChild(d);
      return;
    }
    if (it.kind === 'note') {
      parent.appendChild(el('p', 'note', it.text));
      return;
    }
    if (it.kind === 'button') {
      const b = el('button', 'btn', it.label);
      b.type = 'button';
      b.addEventListener('click', () => it.onClick());
      parent.appendChild(b);
      return;
    }
    const row = el('label', 'row');
    row.appendChild(el('span', 'lab', it.label));
    const changed = () => onChange(it);
    if (it.kind === 'range') {
      const s = el('input');
      s.type = 'range';
      s.min = 0; s.max = 1000; s.step = 1;
      const n = el('input', 'num');
      n.type = 'number';
      n.step = 'any';
      const show = () => {
        const v = it.get();
        s.value = toSlider(it, v);
        n.value = fmt(v, it.digits);
      };
      s.addEventListener('input', () => {
        const v = fromSlider(it, +s.value);
        it.set(v);
        n.value = fmt(v, it.digits);
        changed();
      });
      n.addEventListener('change', () => {
        const v = parseFloat(n.value);
        if (!Number.isFinite(v)) return show();
        it.set(v);
        s.value = toSlider(it, v);
        changed();
      });
      row.append(s, n);
      if (it.unit) row.appendChild(el('span', 'unit', it.unit));
      refreshers.push(show);
    } else if (it.kind === 'select') {
      const s = el('select');
      for (const [v, label] of it.options) {
        const o = el('option', null, label);
        o.value = String(v);
        s.appendChild(o);
      }
      s.addEventListener('change', () => {
        const opt = it.options.find(([v]) => String(v) === s.value);
        it.set(opt ? opt[0] : s.value);
        changed();
      });
      row.appendChild(s);
      refreshers.push(() => { s.value = String(it.get()); });
    } else if (it.kind === 'check') {
      const c = el('input');
      c.type = 'checkbox';
      c.addEventListener('change', () => { it.set(c.checked); changed(); });
      row.classList.add('chk');
      row.insertBefore(c, row.firstChild);
      refreshers.push(() => { c.checked = !!it.get(); });
    } else if (it.kind === 'color') {
      const c = el('input');
      c.type = 'color';
      c.addEventListener('input', () => { it.set(unhex(c.value)); changed(); });
      row.appendChild(c);
      refreshers.push(() => { c.value = hex(it.get()); });
    } else if (it.kind === 'vec3') {
      const box = el('span', 'vec');
      const ns = [0, 1, 2].map((i) => {
        const n = el('input', 'num');
        n.type = 'number';
        n.step = it.step ?? 'any';
        n.title = 'XYZ'[i];
        n.addEventListener('change', () => {
          const v = [...it.get()];
          const x = parseFloat(n.value);
          if (!Number.isFinite(x)) return;
          v[i] = x;
          it.set(v);
          changed();
        });
        box.appendChild(n);
        return n;
      });
      row.appendChild(box);
      refreshers.push(() => { it.get().forEach((x, i) => { ns[i].value = fmt(x, it.digits); }); });
    }
    parent.appendChild(row);
  };
  for (const it of items.filter(Boolean)) add(container, it);
  const refresh = () => { for (const r of refreshers) r(); };
  refresh();
  if (scroller) scroller.scrollTop = scroll;
  return refresh;
}
