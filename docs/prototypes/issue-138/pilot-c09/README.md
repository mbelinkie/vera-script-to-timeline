# Pilot: the Resolve review on the live script rows (C09)

One example, a cutaway added inside Footage 1, in both directions. The rows are the
script page's own code, mounted read-only. The review adds only the left panel, the
change marks and the footer, matched to the approved r14 (#137).

Open it with `npm run review:pilot --workspace @vera/project-service-host`. The app
doesn't link to this screen, and its buttons write nothing.

The pictures here put r14 above the pilot. **Differences that come from the script page:**

- **Every Footage card is indented as if it were a cutaway.** The design indents only
  cutaways (30 px, or 22 px at 1024 × 768). The live style was taken from a cutaway card.
  Because of this, connector 3 also runs across the "resumes" strip. This was fixed after the
  pictures were taken (#1926).
- At 1024 × 768 the live cards put a small picture above the title.
- Number badges are smaller, and the first card starts lower.
- The return strip has no picture, and its label is in capitals.
- The last visual's closing bracket is shown.
- Footage 1's closing bracket comes before "[more quietly]". r14 puts it after. The script page
  closes a visual on its last spoken word, and a direction isn't spoken, so this is left as it
  is. (r14 itself puts it before the direction in C07.)

**Two things the review adds to the words,** because the script page doesn't draw them for
a Viewer: the cutaway's opening bracket, and the brackets where Footage 1 pauses and resumes.

The ferry clip reads "needed" instead of "6.2s selected" because the example has no logged
clip range. The new cutaway shows a time that r14 leaves out.
