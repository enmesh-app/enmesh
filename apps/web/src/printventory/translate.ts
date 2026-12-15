// A saved search can contain the same rule in the sidebar and in the query builder.
// Never silently drop an active predicate or treat source text as Hub syntax.
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function translateSearch(raw: string) {
  const reasons = new Set<string>();
  const tokens = new Set<string>();
  let format: string | undefined;
  let excludeNotes = false;
  let searchesText = false;
  const reject = (rule: string) => {
    const label = rule.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    reasons.add(label === "rating gte" ? "minimum rating" : label === "size gt" ? "minimum size" : label);
  };
  function term(kind: string, value: unknown) {
    if (typeof value !== "string" || !value.trim() || /["\x00-\x1f]/.test(value) || value === "__none__") {
      reject(kind);
    } else if (kind === "search") {
      searchesText = true;
      tokens.add(`"${value.trim()}"`);
    } else if (kind === "tag") tokens.add(`tag:"${value.trim()}"`);
    else if (kind === "fileType" && /^(stl|3mf|obj|step|stp|gcode)$/i.test(value)) {
      // Printventory groups both STEP extensions. Hub stores each extension separately.
      const next = /^(step|stp)$/i.test(value) ? "step" : value.toLowerCase();
      if (format && format !== next) return reject("conflicting file types");
      format = next;
      tokens.add("format:" + next);
      if (next === "step") tokens.add("format:stp");
    } else reject(kind);
  }
  function expression(value: unknown) {
    if (!Array.isArray(value)) return reject("search expression");
    for (const token of value) {
      if (!object(token)) reject("search expression");
      else if (token.t === "clause" && token.field === "all") term("search", token.value);
      else if (token.t === "filter" && (token.kind === "tag" || token.kind === "fileType")) term(token.kind, token.value);
      else if (token.t === "filterMulti" && token.kind === "tag") tags(token.values, token.combine);
      else if (token.t !== "op" || token.op !== "AND") {
        reject(String(token.kind ?? token.field ?? token.op ?? token.t ?? "search expression"));
      }
    }
  }
  function tags(value: unknown, combine: unknown) {
    if (!Array.isArray(value)) return reject("tags");
    if (value.length > 1 && combine !== "AND") return reject("tag combination");
    for (const tag of value) term("tag", tag);
  }
  function rules(group: Record<string, unknown>, top: boolean) {
    for (const [key, value] of Object.entries(group)) {
      if (value == null || value === "" || (Array.isArray(value) && !value.length)) continue;
      if (value === false && key.endsWith("Inverted")) continue;
      if (["search", "tag", "fileType"].includes(key)) term(key, value);
      else if (key === "tags") tags(value, group.tagCombine);
      else if (key === "tagCombine") continue;
      else if (key === "searchTokens") expression(value);
      else if (key === "searchIncludeNotes") {
        excludeNotes ||= value === false || value === 0 || value === "0" || value === "false";
      }
      else if (top && (key === "filters" || key === "numeric") && object(value)) rules(value, false);
      else if (top && key === "multiFilterChips" && object(value)) {
        for (const [label, list] of Object.entries(value)) {
          if (Array.isArray(list) && list.length === 0) continue;
          if (label === "tags") tags(list, object(group.multiFilterCombine) ? group.multiFilterCombine.tags : undefined);
          else reject(label);
        }
      } else if (top && ["sortOption", "multiFilterCombine"].includes(key)) continue;
      else if (top && key === "searchBoolTokens") expression(value);
      else if (value !== "all" || !["printed", "isNew", "favorite", "rating", "ratingMin"].includes(key)) reject(key);
    }
  }

  try {
    const state: unknown = JSON.parse(raw);
    if (object(state)) rules(state, true);
    else reject("invalid saved search");
  } catch { reject("invalid saved search"); }
  // The source can save the text clause and the notes preference at different levels.
  if (searchesText && excludeNotes) reject("exclude notes");
  const query = [...tokens].join(" ");
  if (!query && !reasons.size) reject("empty search");
  if (query.length > 1000) reject("query length");
  return { query: reasons.size ? null : query, reasons: [...reasons] };
}
