// Data-free template normalization. Unknown or dynamic constructs are explicit
// diagnostics; captured source values are never used as project content.
const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const htmlTags = new Set("div span p main section article header footer nav aside h1 h2 h3 h4 h5 h6 ul ol li dl dt dd strong b em i small label button input textarea select option img br hr a table thead tbody tr td th caption fieldset legend time sup sub".split(" "));
const svgTags = new Set("svg g path rect circle ellipse line polyline polygon title desc".split(" "));
const safeSvg = new Set("viewBox width height x y x1 x2 y1 y2 cx cy r rx ry d points fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule transform opacity preserveAspectRatio".split(" "));
const staticAttrs = new Set(["role", "aria-hidden", "aria-expanded", "aria-pressed", "aria-selected", "aria-disabled", "aria-checked", "aria-current", "tabindex", "disabled", "inert"]);
const token = /^[a-zA-Z0-9 -]*$/u;
const urlValue = /(?:url\s*\(|image-set\s*\(|(?:data|blob|https?|javascript):|attr\s*\(|\\)/iu;
// Restrict generated declarations to styling rather than arbitrary sample data.
// Custom variables are included only when they are scalar styling tokens.
export const styling = /^(?:display|position|visibility|opacity|overflow(?:-[xy])?|z-index|box-sizing|(?:min-|max-)?(?:width|height|inline-size|block-size)|(?:padding|margin|border)(?:-[a-z-]+)?|(?:row-|column-)?gap|(?:grid|flex)(?:-[a-z-]+)?|(?:align|justify|place)-[a-z-]+|(?:font|text)(?:-[a-z-]+)?|line-height|letter-spacing|white-space(?:-collapse)?|word-break|overflow-wrap|vertical-align|color|background(?:-[a-z-]+)?|box-shadow|outline(?:-[a-z-]+)?|cursor|transform(?:-origin)?|(?:top|bottom|left|right)|inset(?:-[a-z-]+)?|object-(?:fit|position)|aspect-ratio|fill|stroke(?:-[a-z-]+)?|pointer-events|user-select|-webkit-font-smoothing)$/u;
const scalar = /^(?:[-+\d. ,%a-zA-Z#()/]+)$/u;

// Rule set 2 (DF-05, #1136): the remaining constructs of the S03 r36 authoring
// designs and the Table mockups. Opt-in per recipe, so rule set 1 output stays
// byte-identical. Every addition is a fixed element, an enumerated role or a
// static attribute with a constrained value; nothing here can carry markup,
// a URL or a handler.
const authoringTags = new Set("mark form details summary pre output".split(" "));
const authoringRoles = /^(?:radiogroup|alert|alertdialog|toolbar|tablist|slider|progressbar|meter|menubar|menuitemradio|menuitemcheckbox|listbox|log|timer|tooltip|navigation|search|searchbox|spinbutton|grid|gridcell|rowgroup|tree|treeitem|banner|main|complementary|contentinfo|form|article|figure|scrollbar)$/u;
const inputTypes = /^(?:text|number|checkbox|radio|range|search|email|url|tel)$/u;
const number = /^-?\d+(?:\.\d+)?$/u;
const booleanAttrs = new Set(["checked", "open", "selected", "readonly", "multiple"]);
const fontStack = /^(?:[A-Za-z][A-Za-z0-9-]*|"[A-Za-z0-9 -]+")(?:\s*,\s*(?:[A-Za-z][A-Za-z0-9-]*|"[A-Za-z0-9 -]+"))*$/u;
const designName = /^[A-Za-z0-9][A-Za-z0-9 .-]*$/u;
// The static value rule set 2 keeps for an attribute, or undefined.
function authoringAttr(tag, name, value, attrs) {
  if (name === "type" && tag === "input" && inputTypes.test(value)) return value;
  if (["min", "max", "step"].includes(name) && tag === "input" && (number.test(value) || (name === "step" && value === "any"))) return value;
  if (booleanAttrs.has(name) && value === "") return "";
  if (name === "draggable" && /^(?:true|false)$/u.test(value)) return value;
  // An imported component host keeps its design component name (not project data).
  if (name === "data-sc-name" && /(?:^|\s)sc-host(?:\s|$)/u.test(attrs.class ?? "") && designName.test(value)) return value;
}

export function cleanStyles(styles, diagnostic, { custom = false, rules = 1 } = {}) {
  const result = {};
  for (const [key, raw] of Object.entries(styles ?? {})) {
    const value = raw.trim();
    if (!value) continue;
    if (urlValue.test(value)) {
      diagnostic("external-or-dynamic-style", key);
      continue;
    }
    if (key.startsWith("--")) {
      if (custom && /^--[a-z][a-z0-9-]*$/u.test(key) && scalar.test(value) &&
          /^(?:[-+.\d#]|rgba?\(|hsla?\(|var\()/u.test(value)) result[key] = value;
      else if (custom && rules >= 2 && /^--(?:font-[a-z0-9-]+|[a-z0-9-]+-family)$/u.test(key) && fontStack.test(value)) result[key] = value;
      else if (custom) diagnostic("unresolved-custom-property", key);
      continue;
    }
    if (key === "content") continue;
    if (!styling.test(key)) continue;
    if (/[;{}<>]/u.test(value)) { diagnostic("unsafe-style", key); continue; }
    // Do not serialize logical size aliases which can override physical sizes,
    // or CSS shorthands which can override captured border longhands.
    if (/^(?:inline-size|block-size|border|padding|margin|background|font|grid|flex|outline)$/u.test(key) ||
        /^(?:border|padding|margin)-(?:block|inline)(?:-|$)/u.test(key) ||
        /^border-(?:top|right|bottom|left)$/u.test(key)) continue;
    result[key] = value;
  }
  return result;
}

export function normalize(root, { frame = false, rules = 1 } = {}) {
  if (![1, 2].includes(rules)) throw Error("Unknown lift rule set: " + rules);
  const diagnostics = new Set(), constructs = new Set(), slots = [];
  const diagnostic = (kind, detail) => diagnostics.add(kind + ": " + detail);
  let nodeCount = 0;
  const slot = (path, kind, semantic) => {
    const key = path + ":" + kind;
    slots.push({ key, kind, semantic });
    return { slot: key };
  };
  const visit = (node, path, parentSemantic = "region", inProse = false) => {
    if (Object.hasOwn(node, "text")) {
      return /^\s*$/u.test(node.text) ? { whitespace: node.text } : slot(path, "text", parentSemantic);
    }
    nodeCount++;
    const { tag, namespace, attrs = {} } = node;
    const role = typeof attrs.role === "string" && (/^(?:img|button|group|heading|region|list|listitem|checkbox|radio|switch|tab|tabpanel|menu|menuitem|status|dialog|presentation|none|note|separator|textbox|combobox|option|table|row|cell|columnheader|rowheader)$/u.test(attrs.role) ||
      (rules >= 2 && authoringRoles.test(attrs.role))) ? attrs.role : undefined;
    const semantic = Object.keys(attrs).find((key) => /^data-(?:w|slot|rowband|rowstrip|leftcell|rowid|rowmenu|secmore|section|occ|lane|cap|emptysec|sechead|ovis|othumb)$/u.test(key)) ?? role ?? tag;
    const supported = namespace === HTML ? htmlTags.has(tag) || (rules >= 2 && authoringTags.has(tag)) : namespace === SVG && svgTags.has(tag);
    if (!supported) diagnostic("unsupported-element", tag);
    if (namespace === SVG) constructs.add("svg");
    if (Object.hasOwn(attrs, "data-w")) constructs.add("word-run");
    if (Object.hasOwn(attrs, "data-slot")) {
      constructs.add("visual-slot");
      const label = attrs["aria-label"] ?? "";
      if (/\bstill\b/iu.test(label)) constructs.add("still");
      if (/\bfootage\b/iu.test(label)) constructs.add("footage");
      if (/\bon camera\b/iu.test(label)) constructs.add("on-camera");
    }
    if (Object.hasOwn(attrs, "data-cap")) constructs.add("anchor-cap");
    if (Object.hasOwn(attrs, "data-sechead") || /^h[1-6]$/u.test(tag)) constructs.add("heading");
    if (tag === "button" || attrs.role === "button") constructs.add("control");
    if (rules >= 2) {
      if (["input", "select", "textarea", "form"].includes(tag)) constructs.add("form-control");
      if (tag === "table") constructs.add("table");
      if (tag === "details") constructs.add("disclosure");
      if (tag === "mark") constructs.add("highlight");
      if (/(?:^|\s)sc-host(?:\s|$)/u.test(attrs.class ?? "") && Object.hasOwn(attrs, "data-sc-name")) {
        constructs.add("imported-component");
        // The runtime draws a placeholder when the component's source is missing.
        if (/(?:^|\s)sc-has-error(?:\s|$)/u.test(attrs.class)) diagnostic("unresolved-imported-component", attrs["data-sc-name"]);
      }
    }
    const attributes = {};
    for (const [name, value] of Object.entries(attrs)) {
      const kept = rules >= 2 ? authoringAttr(tag, name, value, attrs) : undefined;
      if (kept !== undefined) { attributes[name] = kept; continue; }
      if (rules >= 2 && name === "type" && tag === "button") continue; // always type="button" below
      if (/^on/iu.test(name) || ["style", "class", "srcdoc", "contenteditable", "data-dc-tpl", "form", "formaction"].includes(name)) {
        if (!["style", "class", "data-dc-tpl"].includes(name)) diagnostic("omitted-active-attribute", name);
        continue;
      }
      if (["src", "srcset", "href", "xlink:href", "poster"].includes(name)) {
        slot(path, "media-" + name, semantic);
        diagnostic("unbound-media", name);
        constructs.add("media");
        continue;
      }
      if (namespace === SVG && safeSvg.has(name) && !urlValue.test(value) && scalar.test(value)) attributes[name] = value;
      else if (name === "role" && role) attributes[name] = role;
      else if (staticAttrs.has(name) && name !== "role" && token.test(value) &&
        /^(?:|true|false|mixed|page|step|location|date|time|-?\d+)$/u.test(value)) attributes[name] = value;
      else if (/^(?:aria-[a-z-]+|data-[a-z0-9-]+|id|title|alt|name|value|placeholder|for)$/u.test(name)) {
        attributes[name] = slot(path, name, semantic);
      } else diagnostic("unsupported-attribute", name);
    }
    if (tag === "button") attributes.type = "button";
    if (["input", "textarea", "select"].includes(tag)) attributes.disabled = "";
    if (attrs.role === "img" || tag === "img" || /url\s*\(/iu.test(node.styles?.["background-image"] ?? "")) {
      constructs.add("media");
      slot(path, "media", semantic);
    }
    const pseudo = {};
    for (const [name, styles] of Object.entries(node.pseudo ?? {})) {
      if (!["::before", "::after"].includes(name)) continue;
      constructs.add("pseudo");
      const clean = cleanStyles(styles, diagnostic);
      if (styles.content === '""') clean.content = '""';
      else {
        diagnostic("unbound-pseudo-content", name);
        slot(path, "pseudo-" + name, semantic);
        continue;
      }
      pseudo[name] = clean;
    }
    // The locked prototype renders tokenized sample prose (one appended space
    // per word and separate paragraph markers). Our data-prose bindings carry
    // literal saved text instead. Preserve its whitespace rather than applying
    // the prototype's sample-text collapse, including on nested word/gap spans.
    // All other captured declarations (including text-wrap-mode) stay intact.
    const literalProse = namespace === HTML &&
      ((tag === "p" && Object.hasOwn(attrs, "data-prose")) || (inProse && tag === "span"));
    const styles = cleanStyles(node.styles, diagnostic, { custom: path === "0", rules });
    if (literalProse && styles["white-space-collapse"] === "collapse") styles["white-space-collapse"] = "preserve";
    const children = (node.children ?? []).map((child, index) => visit(child, path + "." + index, semantic, literalProse));
    return { tag, namespace, supported, path, attrs: frame ? {} : attributes, styles,
      pseudo, children, ...(node.boundary ? { boundary: true } : {}) };
  };
  const tree = visit(root, "0");
  return { tree, nodeCount, slots, constructs: [...constructs].sort(), diagnostics: [...diagnostics].sort() };
}

export function auditSnapshots(snapshots) {
  return snapshots.map(({ viewport, occurrenceCount, bandCount, rows }) => {
    const inventory = rows.map(({ root, ...row }) => {
      const result = normalize(root);
      return { ...row, nodeCount: result.nodeCount, slots: result.slots.length,
        constructs: result.constructs, unsupported: result.diagnostics };
    });
    if (inventory.length !== occurrenceCount || inventory.reduce((n, row) => n + row.bands, 0) !== bandCount) throw Error("Incomplete row inventory");
    return { viewport, occurrenceCount, bandCount, rows: inventory };
  });
}
