// Runs before AI-written drawing code, in the same worker. It takes away everything except
// JavaScript and a canvas, and adds the helpers that code is told about.
const __post = self.postMessage.bind(self);
const __listen = self.addEventListener.bind(self);
const __random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
{
  const keep = new Set([
    "Object", "Array", "Math", "Number", "String", "Boolean", "Symbol", "Map", "Set", "WeakMap", "WeakSet", "JSON", "Promise", "Proxy",
    "Reflect", "RegExp", "Date", "BigInt", "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "Iterator", "Intl",
    "ArrayBuffer", "DataView", "Float32Array", "Float64Array", "Uint8Array", "Uint8ClampedArray", "Uint16Array", "Uint32Array",
    "Int8Array", "Int16Array", "Int32Array", "parseInt", "parseFloat", "isNaN", "isFinite", "NaN", "Infinity", "undefined",
    "OffscreenCanvas", "Path2D", "ImageData", "DOMMatrix", "DOMPoint", "structuredClone", "constructor", "globalThis", "self", "console",
    "hasOwnProperty", "toString", "valueOf", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString",
  ]);
  for (let at = self; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
    for (const name of Object.getOwnPropertyNames(at)) {
      if (keep.has(name)) continue;
      try { if (!delete at[name]) Object.defineProperty(at, name, { value: undefined }); } catch { /* fixed by the browser */ }
    }
  }
}

const clamp = (n, min = 0, max = 1) => Math.min(max, Math.max(min, n));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  linear: (t) => t,
  in: (t) => t ** 3,
  out: (t) => 1 - (1 - t) ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  back: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  elastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};
/** 0 before `start`, 1 after `start + length`, eased in between. */
const between = (t, start, length, curve = ease.out) => curve(clamp((t - start) / length));
const noise = (x) => {
  const at = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const i = Math.floor(x), f = x - i;
  return lerp(at(i), at(i + 1), f * f * (3 - 2 * f)) * 2 - 1;
};
const FONTS = {
  sans: '"Avenir Next", "Segoe UI", system-ui, sans-serif', geometric: 'Futura, "Century Gothic", sans-serif',
  grotesk: '"Helvetica Neue", Arial, sans-serif', condensed: '"DIN Condensed", Impact, "Arial Narrow", sans-serif',
  heavy: '"Arial Black", Impact, sans-serif', serif: 'Baskerville, Georgia, serif', elegant: 'Didot, "Bodoni 72", Georgia, serif',
  slab: 'Rockwell, "American Typewriter", serif', mono: 'Menlo, Consolas, monospace', hand: '"Marker Felt", "Comic Sans MS", cursive',
  rounded: '"Arial Rounded MT Bold", "Hiragino Maru Gothic ProN", sans-serif',
};
const font = (size, family = "sans", weight = 700, italic = false) => `${italic ? "italic " : ""}${weight} ${size}px ${FONTS[family] ?? family}`;
const __ruler = new OffscreenCanvas(1, 1).getContext("2d");
/** The largest size, up to `size`, at which `text` fits in `width`. */
const fit = (text, width, size, family, weight) => {
  __ruler.font = font(size, family, weight);
  return Math.min(size, (size * width) / Math.max(1, __ruler.measureText(text).width));
};
const wrap = (text, width, size, family, weight) => {
  __ruler.font = font(size, family, weight);
  const lines = [""];
  for (const word of text.split(/\s+/)) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && __ruler.measureText(next).width > width) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  return lines;
};
/** Draws a picture to fill a box, cropping what does not fit, or whole if `whole` is true. */
const picture = (ctx, image, x, y, w, h, whole = false) => {
  if (!image) return;
  const scale = (whole ? Math.min : Math.max)(w / image.width, h / image.height);
  const [iw, ih] = [image.width * scale, image.height * scale];
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(image, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  ctx.restore();
};
