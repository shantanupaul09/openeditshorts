import { describe, expect, it } from "vitest";
import { type Action, SCHEMA, applyActions, buildPrompt, parseReply } from "./ai";
import {
  type Media, addAudio, addClip, addMedia, addOverlay, addTitle, adjust, captionLines, clipAt, colorMatrix, correctWords, cutAt, cutRange,
  detachAudio, duplicateItem, emptyProject, formatTime, parseProject, place, rows, sentences, splitItem, totalLength, trimTo,
} from "./project";
import { RECIPES } from "./recipes";
import { textRuns } from "./titles";

const info: Omit<Media, "id"> = { path: "/secret/a.mp4", name: "a.mp4", kind: "video", duration: 20, width: 1920, height: 1080, hasAudio: true, poster: null };
function setup() {
  const p = emptyProject();
  addMedia(p, info);
  addMedia(p, { ...info, path: "/song.mp3", name: "song.mp3", kind: "audio" });
  addClip(p, "m1");
  return p; // media m1, m2; clip c3
}
const words = "Hello there. Um this is a test".split(" ").map((text, i) => ({ text, start: i, end: i + 0.8 }));
const quiet = async (): Promise<[number, number][]> => [[2, 4], [10, 12]];
const draw = async () => ({
  ...info, path: `graphic:${Math.random()}`, name: "Opener", kind: "graphic" as const, duration: 4, hasAudio: false,
  graphic: { code: "SECRET_CODE", brief: "An opener", style: "", transparent: false, images: [] },
});
const spans = (p: ReturnType<typeof setup>) => p.clips.map((c) => [c.in, c.out]);

describe("timeline", () => {
  it("cuts from the middle, the edges and everything", () => {
    const p = setup();
    expect(cutRange(p, "c3", 5, 8)).toHaveLength(2);
    expect(spans(p)).toEqual([[0, 5], [8, 20]]);
    cutRange(p, "c3", -1, 1);
    expect(spans(p)[0]).toEqual([1, 5]);
    expect(cutRange(p, "c3", 0, 99)).toEqual([]);
    expect(p.clips).toHaveLength(1);
  });
  it("keeps fades on the outer edges of a split", () => {
    const p = setup();
    Object.assign(p.clips[0], { fadeIn: 1, fadeOut: 1, speed: 2, transition: "fade" });
    splitItem(p, "c3", 10);
    expect(p.clips.map((c) => [c.fadeIn, c.fadeOut, c.transition])).toEqual([[1, 0, "fade"], [0, 1, "none"]]);
    expect(totalLength(p)).toBe(10);
  });
  it("overlaps clips for transitions, never more than half of either", () => {
    const p = setup();
    addClip(p, "m1", 0, 1);
    addClip(p, "m1", 0, 10);
    p.clips.forEach((c) => Object.assign(c, { transition: "fade", transitionSeconds: 2 }));
    expect(place(p.clips).map((x) => [x.start, x.end, x.overlap])).toEqual([[0, 20, 0], [19.5, 20.5, 0.5], [20, 30, 0.5]]);
    expect(clipAt(p.clips, 19.7)?.index).toBe(1);
  });
  it("edits overlays and audio in place", () => {
    const p = setup();
    const o = addOverlay(p, "m1", 4, 0, 10);
    expect(splitItem(p, o.id, 6)).toMatchObject({ start: 10, in: 6, out: 10 });
    const a = detachAudio(p, "c3");
    expect([a.out, p.clips[0].volume]).toEqual([20, 0]);
    expect(duplicateItem(p, a.id)).toMatchObject({ start: 20 });
    expect(() => adjust(p, a.id, "zoom", 2)).toThrow("does not apply to audio");
    expect(() => addClip(p, "m2")).toThrow("no picture");
    expect(rows([[0, 5], [3, 6], [5, 9]], (x) => x as [number, number])).toEqual([0, 1, 0]);
  });
  it("cuts and trims at timeline times", () => {
    const p = setup();
    p.clips[0].speed = 2;
    cutAt(p, "c3", 4);
    expect(spans(p)).toEqual([[0, 8], [8, 20]]);
    trimTo(p, p.clips[1].id, 5, "start");
    trimTo(p, "c3", 3, "end");
    expect(spans(p)).toEqual([[0, 6], [10, 20]]);
    const t = addTitle(p, { text: "Hi", start: 1, end: 5 });
    expect(cutAt(p, t.id, 2)).toMatchObject({ start: 2, end: 5 });
    expect(() => cutAt(p, "c3", 2.99)).toThrow("too close");
    const old = JSON.parse(JSON.stringify(p));
    delete old.clips[0].key;
    expect(parseProject(JSON.stringify(old)).clips[0].key).toBe("");
  });
  it("formats time without showing 60 seconds", () => {
    expect([59.97, 61.25, 0].map(formatTime)).toEqual(["1:00.0", "1:01.3", "0:00.0"]);
  });
});

describe("captions", () => {
  it("follow cuts and speed", () => {
    const p = setup();
    p.media[0].words = structuredClone(words);
    cutRange(p, "c3", 0, 3);
    p.clips[0].speed = 2;
    const [line] = captionLines(p);
    expect(line.words.map((w) => w.text)).toEqual(["this", "is", "a", "test"]);
    expect(line.words[1].start).toBeCloseTo(0.5);
    expect(line.words[1].end).toBeCloseTo(0.9);
    p.clips[0].volume = 0;
    expect(captionLines(p)).toEqual([]);
  });
  it("can be corrected", () => {
    const p = setup();
    p.media[0].words = structuredClone(words);
    expect(sentences(words).map((s) => s.text)).toEqual(["Hello there.", "Um this is a test"]);
    correctWords(p, "m1", 2, 7, "This is one");
    expect(p.media[0].words.map((w) => w.text)).toEqual(["Hello", "there.", "This", "is", "one"]);
    expect(p.media[0].words.at(-1)!.end).toBeCloseTo(6.8);
    correctWords(p, "m1", 0, 2, "");
    expect(p.media[0].words).toHaveLength(3);
  });
  it("draw each distinct picture once", () => {
    const p = setup();
    addTitle(p, { text: "Hi", start: 1, end: 2, animation: "none" });
    expect(textRuns(p, 90, 30)).toMatchObject({ runs: [[0, 30], [1, 30], [0, 30]] });
    expect(textRuns(setup(), 90, 30).runs).toEqual([]);
  });
});

it("turns looks into the matching color matrix", () => {
  const base = { brightness: 1, contrast: 1, saturation: 1 };
  expect(colorMatrix({ ...base, look: "none" })).toBeNull();
  const mono = colorMatrix({ ...base, saturation: 1.7, look: "mono" })!;
  mono.forEach((x, i) => expect(x).toBeCloseTo([0.213, 0.715, 0.072][i % 3], 2));
  // White stays white when hue and saturation change.
  const cool = colorMatrix({ ...base, look: "cool" })!;
  for (const r of [0, 3, 6]) expect(cool[r] + cool[r + 1] + cool[r + 2]).toBeCloseTo(1, 2);
});

describe("AI edits", () => {
  const run = (actions: object[], p = setup()) => applyActions(p, actions as Action[], {
    findSilence: quiet, makeGraphic: draw, findBackground: async () => "#12c034",
    makeMedia: async (_, kind, from, to) => ({ ...info, path: `/made/${kind}${from}`, name: kind, kind: kind === "still" ? "image" : "video", duration: kind === "still" ? 5 : to - from }),
  });
  const title = { text: "Hi", start: 0, end: 3, x: 50, y: 20, size: 500, color: "url(x)", font: "clean", style: "box", animation: "pop" };

  it("keeps an id usable after cuts", async () => {
    const { project } = await run([
      { action: "cut_range", id: "c3", from: 5, to: 8 },
      { action: "cut_range", id: "c3", from: 15, to: 16 },
      { action: "adjust", id: "c3", property: "speed", value: 99 },
      { action: "trim", id: "c3", in: 1, out: 18 },
    ]);
    expect(spans(project)).toEqual([[1, 5], [8, 15], [16, 18]]);
    expect(project.clips.every((c) => c.speed === 4)).toBe(true);
  });
  it("moves the pieces of a split clip together", async () => {
    const p = setup();
    addClip(p, "m1", 0, 1);
    addClip(p, "m1", 1, 2);
    const { project } = await run([{ action: "split", id: "c3", at: 10 }, { action: "move_clip", id: "c3", index: 1 }], p);
    expect(spans(project)).toEqual([[0, 1], [0, 10], [10, 20], [1, 2]]);
  });
  it("removes silence with padding", async () => {
    const { project, changes } = await run([{ action: "remove_silence", id: "all", minSeconds: 0.5 }]);
    expect(spans(project)).toEqual([[0, 2.1], [3.9, 10.1], [11.9, 20]]);
    expect(changes).toEqual(["Cut 3.6 seconds of silence"]);
  });
  it("is all or nothing", async () => {
    const p = setup();
    await expect(run([{ action: "delete", id: "c3" }, { action: "delete", id: "zzz" }], p)).rejects.toThrow("not on the timeline");
    expect(p.clips).toHaveLength(1);
    await expect(run([{ action: "set_captions", on: true, style: "box" }], p)).rejects.toThrow("no transcript");
  });
  it("builds a full edit", async () => {
    const { project } = await run([
      { action: "set_canvas", aspect: "9:16", fit: "cover" },
      { action: "split", id: "c3", at: 10 },
      { action: "set_transition", id: "all", transition: "fade", seconds: 1 },
      { action: "set_look", id: "all", look: "warm" },
      { action: "add_audio", mediaId: "m2", in: 0, out: 15, start: 0, volume: 0.2 },
      { action: "add_overlay", mediaId: "m1", in: 2, out: 4, start: 5, x: 50, y: 50, scale: 100 },
      { action: "add_title", ...title },
    ]);
    expect(project).toMatchObject({
      aspect: "9:16", audio: [{ volume: 0.2 }], overlays: [{ start: 5, scale: 100, volume: 0 }], titles: [{ size: 30, color: "#ffffff" }],
    });
    expect(totalLength(project)).toBe(19);
  });
  it("adds and redraws motion graphics", async () => {
    const brief = { action: "add_graphic", brief: "x", style: "pop-style", seconds: 4 };
    const { project, changes } = await run([
      { ...brief, start: 0.3, placement: "scene" },
      { ...brief, start: 6, placement: "on_top" },
    ]);
    expect(project.clips.map((c) => c.out)).toEqual([4, 20]);
    expect(project.overlays[0]).toMatchObject({ start: 6, scale: 100, x: 50 });
    expect(changes[0]).toBe("Made the motion graphic “Opener”, following Pop style");
    const prompt = buildPrompt(project, null, 0, [], "x");
    expect(prompt).toContain("An opener");
    expect(prompt).not.toContain("SECRET_CODE");
    const id = project.clips[0].mediaId;
    expect((await run([{ action: "change_graphic", mediaId: id, change: "red" }], project)).project.clips[0].out).toBe(4);
    await expect(run([{ action: "change_graphic", mediaId: "m1", change: "red" }])).rejects.toThrow("not a motion graphic");
  });
  it("replaces a green screen", async () => {
    const p = setup();
    addMedia(p, { ...info, path: "/beach.mp4", name: "beach.mp4", duration: 7 });
    const { project } = await run([
      { action: "remove_background", id: "c3", color: "auto" },
      { action: "put_behind", id: "c3", mediaId: "m4" },
      { action: "adjust", id: "c3", property: "cropLeft", value: 0.6 },
      { action: "adjust", id: "c3", property: "cropRight", value: 0.6 },
      { action: "set_mask", id: "c3", mask: "circle" },
    ], p);
    expect(spans(project)).toEqual([[0, 7], [0, 7], [0, 6]]);
    expect(project.overlays[0]).toMatchObject({ key: "#12c034", start: 0, out: 20, scale: 100, volume: 1, cropLeft: 0.6, mask: "circle" });
    expect(project.overlays[0].cropRight).toBeCloseTo(0.3);
    await expect(run([{ action: "remove_background", id: "c3", color: "green" }])).rejects.toThrow("must look like");
    await expect(run([{ action: "set_mask", id: "c3", mask: "circle" }])).rejects.toThrow("does not apply");
  });
  it("freezes and reverses", async () => {
    const { project } = await run([
      { action: "freeze_frame", id: "c3", at: 5, seconds: 2 },
      { action: "adjust", id: "c3", property: "speed", value: 2 },
      { action: "reverse", id: "c3" },
    ]);
    expect(spans(project)).toEqual([[0, 15], [0, 5], [0, 2]]);
    expect(project.clips.map((c) => c.speed)).toEqual([2, 2, 1]);
  });
  it("loads every recipe", () => {
    expect(RECIPES.length).toBe(118);
    for (const r of RECIPES) expect(r.about.length, r.id).toBeGreaterThan(20);
    expect(new Set(RECIPES.map((r) => r.id)).size).toBe(118);
  });
  it("rejects malformed replies", () => {
    expect(parseReply('```json\n{"reply":"ok","actions":[]}\n```').reply).toBe("ok");
    for (const a of [{ action: "rm" }, { action: "toString" }, { action: "split", id: "c3", at: "2" }, { action: "set_canvas", aspect: "2:1", fit: "cover" }, { action: "clean_audio", id: "all", on: 1 }]) {
      expect(() => parseReply(JSON.stringify({ reply: "", actions: [a] }))).toThrow("could not use");
    }
    expect(() => parseReply("Sure!")).toThrow("could not use");
  });
  it("sends the transcript but no file paths", () => {
    const p = setup();
    p.media[0].words = words;
    const prompt = buildPrompt(p, null, 0, [], "x");
    expect(prompt).not.toContain("/secret");
    expect(prompt).toContain("Hello@0 there.@1 (ends 1.8)");
    expect(buildPrompt(addAudioTo(p), null, 0, [], "x")).toContain('"id":"a');
    expect(JSON.stringify(SCHEMA)).not.toContain("undefined");
  });
});
const addAudioTo = (p: ReturnType<typeof setup>) => { addAudio(p, "m2"); return p; };
