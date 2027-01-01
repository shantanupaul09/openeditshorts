// Creative direction from OpenMotion (Apache-2.0). See third_party/openmotion/README.md.
import designStyles from "../third_party/openmotion/design-styles.json";

const files = import.meta.glob<string>("../third_party/openmotion/skills/*.md", { query: "?raw", import: "default", eager: true });

export interface Recipe {
  id: string;
  name: string;
  about: string;
  /** `edit` recipes guide changes to footage. `graphic` recipes guide new motion graphics. */
  kind: "graphic" | "edit";
  group: string;
  /** Made to sit on top of a video rather than fill the screen. */
  onTop: boolean;
  text: string;
  /** Main colors the recipe names, if it names enough to be recognizable. */
  colors: string[];
}

const EDITING = ["edit-to-script", "shortlist-shorts", "livestream-clips", "multi-clips-to-reels", "caption-styling",
  "bilingual-captions", "motion-graphic-placement", "doc-promo", "ad-script"];
const GROUPS: [string, RegExp][] = [
  ["On top of a presenter", /presenter (video|review)/],
  ["Logos and openers", /logo reveal|logo like|logo sting|brand reveal|opener|-logo\b/],
  ["Posters and offers", /poster|sale|promotion|offer|cover options/],
  ["Explainers", /explainer|explain|story|lesson|tutorial|how-to|narrated|scenes|map video|slides|article/],
];

const palette = (text: string) => {
  const colors = [...new Set((text.match(/#[0-9a-f]{6}\b/gi) ?? []).map((c) => c.toLowerCase()))].slice(0, 5);
  return colors.length >= 3 ? colors : [];
};
const sentence = (text: string) => text[0].toUpperCase() + text.slice(1);

function parse(path: string, text: string): Recipe {
  const id = path.split("/").pop()!.replace(".md", "");
  const description = /description:\s*>-\s*\n([\s\S]*?)\n---/.exec(text)?.[1].replace(/\s+/g, " ").trim() ?? "";
  const [about] = description.replace(/^OpenMotion — /, "").split(" Use ");
  const kind = EDITING.includes(id) ? "edit" : "graphic";
  const group = kind === "edit" ? "Editing" : GROUPS.find(([, match]) => match.test(`${about} ${id}`))?.[0] ?? "Promos";
  return { id, name: sentence(id.replaceAll("-", " ").replace(/\bai\b/, "AI")), about, kind, group, onTop: group === "On top of a presenter", text, colors: palette(text) };
}

export const RECIPES: Recipe[] = [
  ...Object.entries(files).filter(([path]) => !path.includes("design-styles")).map(([path, text]) => parse(path, text)),
  ...designStyles.styles.map(({ zh: _zh, render: _render, ...style }): Recipe => ({
    id: `style-${style.id}`, name: style.name, about: style.idea, kind: "graphic", group: "Design styles", onTop: false, text: JSON.stringify(style, null, 1), colors: palette(JSON.stringify(style)),
  })),
];
export const findRecipe = (id: string | null) => RECIPES.find((r) => r.id === id);

/** Recipes were written for another program, so say which parts to follow. */
export const recipeText = (r: Recipe) => `<recipe name="${r.name}">\n${r.text}\n</recipe>
The recipe is creative direction from a library written for other software. Follow its look, motion, structure, things to avoid and review points. Ignore anything about tools, servers, projects, files, scripts, rendering, generating images or voices, and credits or sign-offs: none of that exists here.`;
