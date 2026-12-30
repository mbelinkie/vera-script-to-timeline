import { nameOfTake, takesElement } from "./presenter-takes-grid.js";

export const cutCaption = cut => cut.betweenRows ? "into this row"
  : (cut.insideSentence ? "in " : "after ") + cut.after.sentence;

const framingName = framing => framing === "tight" ? "Tight" : "Wide";
const reasons = {
  size: "The recording is no bigger than the finished video, so Tight would look soft.",
  hand: "You set the framing on both sides, so VERA left it.",
  size_and_hand: "VERA left the framing you set by hand. The other side is no bigger than the finished video.",
};

export function renderCutDock(panel, cut, actions) {
  const document = panel.ownerDocument;
  const add = (tag, name, copy) => takesElement(document, tag, name, copy);
  const dock = add("section", "takes-cut-dock");
  const warning = cut.jumpCut === "warns";
  const coverAdded = cut.cover?.overTheCut && cut.cover.toFill;
  const caption = cutCaption(cut);
  const title = (warning ? "Jump cut " : "Join ") + caption;
  dock.setAttribute("aria-label", title);
  dock.dataset.warning = String(warning);
  const button = (copy, run, kind = "takes-action") => {
    const control = add("button", kind, copy);
    control.type = "button";
    control.addEventListener("click", () => run(control));
    return control;
  };

  const header = add("header", "takes-cut-header");
  const heading = add("strong", "", coverAdded ? "✓ Cover card added" : (warning ? "⚠ " : "✓ ") + title);
  if (coverAdded) heading.setAttribute("role", "status");
  header.append(heading);
  const play = button("▶ Play cut", source => actions.play("current", title, source));
  play.setAttribute("aria-label", "Play cut");
  header.append(play);
  if (actions.undo) header.append(button("Undo", actions.undo));
  const close = button("✕", actions.close);
  close.setAttribute("aria-label", "Close the join");
  header.append(close);
  dock.append(header);

  if (coverAdded) {
    const card = add("div", "takes-cut-cover-card");
    const thumbnail = add("span", "", "?");
    thumbnail.setAttribute("aria-hidden", "true");
    const text = add("div", "");
    text.append(add("span", "takes-choice-note", "Need to Find"), add("strong", "", "Cover the jump cut"));
    if (actions.coverWords) text.append(add("span", "", "“…" + actions.coverWords + "…”"));
    card.append(thumbnail, text);
    dock.append(card, add("span", "", "Fill it when you’re back in the script, where you can see the row’s other footage."));
    panel.append(dock);
    return close;
  }

  const frames = add("div", "takes-cut-frames");
  for (const [index, side] of [cut.from, cut.to].entries()) {
    if (index === 1) frames.append(add("span", "takes-cut-divider"));
    const picture = add("div", "takes-cut-frame");
    const label = [side ? nameOfTake(side.takeNumber) : "Temp narration", side?.framing && framingName(side.framing)].filter(Boolean).join(" · ");
    picture.setAttribute("role", "img");
    picture.setAttribute("aria-label", (index === 0 ? "Before the cut · " : "After the cut · ") + label);
    const video = add("video", "");
    video.muted = true;
    video.preload = "metadata";
    video.playsInline = true;
    video.setAttribute("aria-hidden", "true");
    picture.append(video, add("span", "", label));
    if (side?.hasPicture && side.frame !== null) actions.thumbnail(video, side, index === 0);
    frames.append(picture);
  }
  dock.append(frames);
  const offers = add("div", "takes-cut-offers");
  if (cut.cover?.overTheCut) offers.append(add("p", "", "✓ Covered with footage"));
  else if (cut.jumpCut === "kept") offers.append(add("p", "", "Jump cut kept"));
  else if (warning && actions.options) {
    const loading = add("p", "", "Checking fixes…");
    loading.setAttribute("role", "status");
    offers.append(loading);
    void actions.options().then(repairs => {
      if (!dock.isConnected) return;
      offers.replaceChildren();
      if (!repairs) { offers.append(add("p", "", "The fixes couldn’t be checked.")); return; }
      const link = (copy, run) => button(copy, run, "takes-cut-link");
      if (repairs.reading) {
        const { takeNumber, from, to } = repairs.reading;
        const label = nameOfTake(takeNumber) + (cut.betweenRows ? " reads through the cut" :
          from === to ? " reads through sentence " + from : " reads " + from + "–" + to);
        offers.append(link(label, source => actions.play("reading", label, source)));
      }
      if (repairs.reason) offers.append(add("p", "", reasons[repairs.reason]));
      if (repairs.framing.length) {
        const line = add("div", "takes-cut-framing");
        const group = add("div", "takes-cut-sides");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", "Framing fix");
        let selected = repairs.framing[0];
        const select = offer => {
          selected = offer;
          for (const control of group.children) control.setAttribute("aria-pressed", String(control.dataset.side === offer.side));
        };
        for (const offer of repairs.framing.toReversed()) {
          const control = button(framingName(offer.framing) + " " + offer.side, () => {
            if (selected !== offer) actions.changeFramingSide();
            select(offer);
          });
          control.dataset.side = offer.side;
          group.append(control);
        }
        select(selected);
        const preview = button("▶ Preview", source => actions.play(selected.side, framingName(selected.framing) + " " + selected.side, source));
        preview.setAttribute("aria-label", "Preview");
        preview.dataset.cutPreview = "";
        const apply = button("Apply", source => actions.save(selected.command, framingName(selected.framing) + " " + selected.side, source),
          "takes-action primary");
        line.append(group, preview, apply);
        offers.append(line);
      }
      if (repairs.release) offers.append(link("Let VERA choose the framing", source => actions.play("release", "VERA’s framing", source)));
      if (repairs.cover) {
        if (repairs.reason) {
          const cover = add("div", "takes-cut-cover");
          const text = add("div", "");
          text.append(add("strong", "", "Cover with footage later"),
            add("div", "", "Adds a Need to Find card over these words."));
          cover.append(text, button("Add card", source => actions.save(repairs.cover, "Cover the jump cut", source), "takes-action primary"));
          offers.append(cover);
        } else offers.append(link("Cover with footage later", source => actions.save(repairs.cover, "Cover the jump cut", source)));
      }
      if (repairs.keep) offers.append(link("Keep the jump cut", source => actions.save(repairs.keep, "Keep the jump cut", source)));
    });
  }
  dock.append(offers);
  panel.append(dock);
  return close;
}
