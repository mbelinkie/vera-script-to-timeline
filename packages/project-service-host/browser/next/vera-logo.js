const SVG = "http://www.w3.org/2000/svg";

/** The VERA logo for dark backgrounds: a gold side for Research, a blue one for Authoring. */
export function veraLogo(document, size) {
  const logo = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ "aria-hidden": "true", class: "vera-logo", width: size, height: size, viewBox: "0 0 48 48" })) {
    logo.setAttribute(name, String(value));
  }
  for (const [fill, d] of [["#c49b50", "M4 8H15L27 40H16Z"], ["#76a5dc", "M33 8H44L32 40H29.5L25.25 28.67Z"]]) {
    const side = document.createElementNS(SVG, "path");
    side.setAttribute("fill", fill);
    side.setAttribute("d", d);
    logo.append(side);
  }
  return logo;
}
