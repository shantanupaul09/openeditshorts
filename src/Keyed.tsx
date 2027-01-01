// Live chroma key. Does the same sums as FFmpeg's chromakey and despill filters, so the export matches.
import { type CSSProperties, useEffect, useRef } from "react";
import { mediaUrl } from "./backend";
import type { Clip, Media } from "./project";

const VERTEX = `attribute vec2 p; varying vec2 at; void main() { at = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAGMENT = `precision highp float;
varying vec2 at; uniform sampler2D picture; uniform vec2 pixel; uniform vec3 key; uniform vec3 amount;
vec2 uv(vec3 c) { return vec2(dot(c, vec3(-0.14822, -0.29099, 0.43921)), dot(c, vec3(0.43921, -0.36778, -0.07142))); }
void main() {
  vec2 k = vec2(dot(key, vec3(-0.16874, -0.33126, 0.5)), dot(key, vec3(0.5, -0.41869, -0.08131)));
  float away = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    away += length(uv(texture2D(picture, at + vec2(x, y) * pixel).rgb) - k) / 1.41421356 / 9.0;
  float a = amount.y > 0.0001 ? clamp((away - amount.x) / amount.y, 0.0, 1.0) : step(amount.x, away);
  vec3 c = texture2D(picture, at).rgb;
  if (key.g > key.r && key.g >= key.b) c.g -= max(c.g - (c.r + c.b) / 2.0, 0.0) * amount.z;
  else if (key.b > key.r) c.b -= max(c.b - (c.r + c.g) / 2.0, 0.0) * amount.z;
  gl_FragColor = vec4(c * a, a);
}`;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function painter(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true })!;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR]]) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const [pixel, key, amount] = [uniform("pixel"), uniform("key"), uniform("amount")];
  return {
    draw(source: HTMLVideoElement | HTMLImageElement, c: Clip) {
      const [w, h] = source instanceof HTMLVideoElement ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
      const scale = Math.min(1, 1280 / Math.max(w, h));
      const [cw, ch] = [Math.round(w * scale), Math.round(h * scale)];
      if (canvas.width !== cw || canvas.height !== ch) Object.assign(canvas, { width: cw, height: ch });
      gl.viewport(0, 0, cw, ch);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform2f(pixel, 1 / w, 1 / h);
      gl.uniform3fv(key, rgb(c.key));
      gl.uniform3f(amount, c.keyRange, c.keySoftness, c.keySpill);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    stop: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  };
}

export function Keyed({ media, clip, style, onError }: { media: Media; clip: Clip; style: CSSProperties; onError: () => void }) {
  const holder = useRef<HTMLVideoElement & HTMLImageElement>(null);
  const settings = useRef(clip);
  settings.current = clip;
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A lost WebGL context cannot be used again, so each run gets a new canvas.
    const canvas = document.createElement("canvas");
    place.current!.append(canvas);
    const paint = painter(canvas);
    const source = holder.current!;
    let frame = 0;
    let shown = "";
    let still = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (media.kind === "video" ? source.readyState < 2 : !source.complete || !source.naturalWidth) return;
      const { key, keyRange, keySoftness, keySpill } = settings.current;
      const now = [source.currentTime, source.seeking, key, keyRange, keySoftness, keySpill].join();
      // After a seek the new picture can arrive a little late, so draw a few more times before resting.
      still = now === shown ? still + 1 : 0;
      shown = now;
      if (still > 20) return;
      try {
        paint.draw(source, settings.current);
      } catch {
        cancelAnimationFrame(frame);
        onError();
      }
    };
    tick();
    return () => { cancelAnimationFrame(frame); paint.stop(); canvas.remove(); };
  }, [media.path]);
  const props = { ref: holder, src: mediaUrl(media.path), crossOrigin: "anonymous" as const, onError, style: { ...style, visibility: "hidden" as const } };
  return (
    <>
      {media.kind === "image" ? <img {...props} alt="" /> : <video {...props} preload="auto" playsInline />}
      <div ref={place} className="keyed" style={style} />
    </>
  );
}

/** The most common color around the edge of the picture, which is where a green screen shows. */
export async function findBackground(media: Media) {
  if (!media.poster) return "#00c000";
  const image = new Image();
  image.src = media.poster;
  await image.decode();
  const [w, h] = [image.naturalWidth, image.naturalHeight];
  const ctx = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, w, h);
  const groups = new Map<number, number[]>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y > h * 0.12 && x > w * 0.12 && x < w * 0.88) continue;
      const i = (y * w + x) * 4;
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      const id = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      const sum = groups.get(id) ?? [0, 0, 0, 0];
      groups.set(id, [sum[0] + r, sum[1] + g, sum[2] + b, sum[3] + 1]);
    }
  }
  const [r, g, b, n] = [...groups.values()].reduce((a, c) => (c[3] > a[3] ? c : a));
  return `#${[r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, "0")).join("")}`;
}
