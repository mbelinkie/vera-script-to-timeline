# Issue 122 research matrix

Retrieved 2026-09-11. This is a bounded process review, not evidence that a
Claude export is inherently faithful. Official guidance establishes supported
handoff capabilities; public community posts are anecdotal workflow signals.

## Official Anthropic guidance

| Source | Applicable finding | VERA rule |
| --- | --- | --- |
| [Get started with Claude Design](https://support.claude.com/en/articles/14604416-get-started-with-claude-design), Anthropic Help Center, published/updated 2026-08-06 | Claude Design can take screenshots, codebases, assets, and design systems as context; it supports versioned work and exports standalone HTML or folders for handoff. | Every VERA handoff must identify one exported version and retain its source hash. A live Claude page is not the implementation reference. |
| [Set up your design system in Claude Design](https://support.claude.com/en/articles/14604397-set-up-your-design-system-in-claude-design), Anthropic Help Center, published/updated 2026-08-06 | Uploaded codebases, prototypes, and assets can supply colors, typography, components, and layout patterns; Anthropic recommends validating the system with a test project. | Include the accepted #32 stylesheet/manifest and asset hashes, then validate one bounded state before expanding the design. |
| [Introducing Claude Design](https://www.anthropic.com/news/claude-design-anthropic-labs), Anthropic, 2026-04-17 | Claude Design supports standalone HTML/folder exports and handoff bundles based on supplied design context. | Treat the export as a versioned input bundle. The receiving implementation must reproduce a named state rather than infer “latest.” |
| [Claude Code power user tips](https://support.claude.com/en/articles/14554000-claude-code-power-user-tips), Anthropic Help Center, retrieved 2026-09-11 | Anthropic emphasizes giving Claude a verification loop and using browser evidence for frontend work. | A VERA implementation is not fidelity-ready until the pinned browser run, named-region report, and interaction checks exist. |
| [Get started with Claude in Chrome](https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome), Anthropic Help Center, retrieved 2026-09-11 | Browser integration is positioned for design comparison, live debugging, and testing. | Use a real browser renderer for reference and candidate; do not approve from source inspection alone. |
| [Claude Design admin guide for Team and Enterprise plans](https://support.claude.com/en/articles/14604406-claude-design-admin-guide-for-team-and-enterprise-plans), Anthropic Help Center, retrieved 2026-09-11 | Anthropic recommends establishing the design system first and reviewing generated output for brand consistency; Claude Design is described as beta. | Preserve Producer review after automation, even when geometry and pixels are measured. Do not silently promote generated design output into the accepted system. |

## Bounded public community sample

These reports are not controlled tests. They are retained because they expose
failure modes the VERA protocol can cheaply prevent.

| Source | Anecdotal signal | VERA rule |
| --- | --- | --- |
| [Claude Design → Claude Code workflow is breaking](https://www.reddit.com/r/ClaudeDesign/comments/1vxxb63/claude_design_claude_code_workflow_is_breaking/), r/ClaudeDesign, 2026-08-25 | A user reports quality loss with a very large, iteration-heavy HTML export; replies suggest handing off smaller components or key pages. | Bound each implementation slice to named states and omit unrelated iterations from its locked source set. This pilot stages one row, not the complete package. |
| [Claude Design handoff to Claude Code doesn't work](https://www.reddit.com/r/ClaudeAI/comments/1t7d5ln/claude_design_handoff_to_claude_code_doesnt_work/), r/ClaudeAI, 2026-05-08 | Users report scale, color, and alignment mismatches after handoff and recommend explicit requirements plus validation. | Carry viewport, tokens, assets, semantic state, and reference images in the handoff; compare measured regions rather than trusting a general handoff request. |
| [Claude Design export to Claude Code](https://www.reddit.com/r/ClaudeDesign/comments/1uq55p2/claude_design_export_to_claude_code/), r/ClaudeDesign, 2026-07 | Users describe exports that include unwanted iterations and recommend naming a specific version and supplying both HTML and screenshots. | Lock one source version by hash and pair it with reference captures at named viewports. Reject source drift instead of guessing which iteration was intended. |

## Absent evidence

No reviewed official page promises that Claude Design exports or Claude-to-code
handoffs are pixel-identical across browsers, operating systems, fonts, device
scales, or later implementation stacks. The community sample does not prove a
failure rate or establish a fidelity threshold. Therefore VERA makes only
region-specific claims from its own retained run; all non-zero differences
remain explicit Producer review items.
