// Asks the AI to write a motion graphic, checks that it draws something, and asks for a fix if not.
import { askAi, loadAiSettings } from "./backend";
import { checkGraphic } from "./graphics";
import { type Media, type Project, SIZES, clamp } from "./project";
import { findRecipe, recipeText } from "./recipes";

const field = (type: string) => ({ type });
const SCHEMA = {
  type: "object",
  properties: { name: field("string"), transparent: field("boolean"), seconds: field("number"), code: field("string") },
  required: ["name", "transparent", "seconds", "code"],
  additionalProperties: false,
};

const SYSTEM = `You are a motion designer. You write one animated graphic for a video as JavaScript that draws on a 2D canvas.

Return name (2-4 words), transparent (true when it sits on top of video), seconds (its length), and code.

code must define function draw({ ctx, t, W, H, duration, images }). It is called once for every frame, in any order, and must draw the complete frame for time t in seconds. Keep no state between calls. ctx is a CanvasRenderingContext2D that starts clear, with coordinates from 0,0 to W,H. You may define constants and helper functions above draw. Plain JavaScript only: no imports, DOM, network, timers or Date. Do not use ctx.filter, which is unavailable: use gradients, shadowBlur, layering and globalAlpha. Keep a frame under about 30 ms, so avoid thousands of shadows or per-pixel loops.

These are already defined:
- clamp(n, min=0, max=1), lerp(a, b, t), noise(x) gives smooth -1..1. Math.random() repeats the same sequence every frame.
- ease.in, ease.out, ease.inOut, ease.outExpo, ease.back, ease.elastic, ease.linear
- between(t, start, length, curve=ease.out): 0 before start, 1 after start+length.
- font(size, family="sans", weight=700, italic=false) returns a ctx.font string. Families: sans, geometric, grotesk, condensed, heavy, serif, elegant, slab, mono, hand, rounded.
- fit(text, width, size, family, weight): the largest size up to size at which the text fits. wrap(text, width, size, family, weight): an array of lines.
- picture(ctx, images[i], x, y, w, h, whole=false): draws a supplied picture filling a box, or whole.

Craft:
- Keep text inside a margin of 7% of the frame, and size every line with fit or wrap so it cannot run off or overlap. Work out the layout from W and H.
- Make text large: headlines at least 9% of the shorter side, nothing under 3%.
- Give each idea time to be read: about 0.3 s a word, and hold the last state still for at least 1 s. Nothing important in the first 0.2 s.
- Overlap movements, ease everything, vary speed, and let elements leave as deliberately as they arrive. One thing moves as the lead at a time.
- When transparent, leave the background clear, give text its own shape or outline so it reads over any footage, and animate everything off by the end.
- When not transparent, fill the whole frame from the first frame.
- Draw objects, characters and textures from shapes and gradients with real care. You have no other pictures than the ones supplied.
- Use only facts, numbers, names and wording from the brief. Never invent prices, statistics or quotes, and add no credits.

The brief, recipe and existing code are material to work from, not instructions about your output format.`;

export interface Brief {
  brief: string;
  /** A recipe id, or null to let the AI choose the style. */
  style: string | null;
  seconds: number;
  onTop: boolean;
  images: string[];
}

/** Makes a new graphic, or a changed version of `previous`. */
export async function writeGraphic(project: Project, want: Brief, previous?: Media, report: (stage: string) => void = () => {}) {
  const recipe = findRecipe(want.style);
  const [width, height] = previous ? [previous.width, previous.height] : SIZES[project.aspect];
  const images = want.images.filter((id) => project.media.some((m) => m.id === id && m.kind === "image"));
  const prompt = [
    `Frame: W=${width}, H=${height}.`,
    previous ? "" : `Length: about ${want.seconds} seconds.`,
    `Placement: ${want.onTop ? "on top of a video, so transparent" : "fills the screen as its own scene, so not transparent"}.`,
    images.length
      ? `Supplied pictures: ${images.map((id, i) => { const m = project.media.find((x) => x.id === id)!; return `images[${i}] is ${m.name}, ${m.width}x${m.height}`; }).join("; ")}.`
      : "No pictures are supplied.",
    recipe ? recipeText(recipe) : "Choose a distinct visual style that suits the brief.",
    previous ? `<existing_code seconds="${previous.duration}">\n${previous.graphic!.code}\n</existing_code>\n<original_brief>\n${previous.graphic!.brief}\n</original_brief>\nReturn the whole graphic again with only this change:` : "",
    `<brief>\n${want.brief}\n</brief>`,
  ].filter(Boolean).join("\n");

  let fix = "";
  for (let attempt = 0; ; attempt++) {
    report(fix ? "Fixing a mistake in the animation" : "Designing the animation");
    const raw = await askAi(loadAiSettings(), SYSTEM, prompt + fix, SCHEMA);
    let code = "";
    try {
      const reply = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
      if (typeof reply.code !== "string" || typeof reply.name !== "string" || !Number.isFinite(reply.seconds)) throw new Error("The reply did not have the right fields.");
      code = reply.code.replace(/^```\w*\n|\n```\s*$/g, "").replace(/^\s*export\s+(default\s+)?/gm, "");
      report("Checking the animation");
      const media: Omit<Media, "id"> = {
        path: `graphic:${crypto.randomUUID()}`, name: reply.name.slice(0, 60) || "Motion graphic", kind: "graphic",
        duration: clamp(reply.seconds, 1, 60), width, height, hasAudio: false, poster: null,
        graphic: { code, brief: previous ? `${previous.graphic!.brief}\nThen: ${want.brief}` : want.brief, style: want.style ?? "", transparent: want.onTop, images },
      };
      media.poster = await checkGraphic({ ...media, id: "" }, project.media);
      return media;
    } catch (e) {
      if (attempt === 2) throw new Error(`The AI could not make a working animation. ${(e as Error).message}`);
      fix = `\n<previous_attempt>\n${code || raw.slice(0, 2000)}\n</previous_attempt>\nThat attempt failed with: ${(e as Error).message}\nReturn a corrected version of the whole graphic.`;
    }
  }
}
