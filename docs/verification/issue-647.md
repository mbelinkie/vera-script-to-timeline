# Project-chosen quote templates (#647)

## Install and selection

From a synced VERA checkout on the Resolve workstation, an operator can
qualify and install an authorized Fusion title for a saved VERA project:

```sh
uv run --frozen python -m vera_timeline_agent.quote_template_cli install PROJECT_UUID \
  --name "Archive Quote" --revision 1 --setting TITLE.setting --profile PROFILE.json
```

The profile names the required Fusion controls, output graph and fit inputs and
pins the setting SHA-256. For split attribution map both `speakerName` and
`speakerTitle`. The command imports the exact bytes into a disposable Studio
project and publishes the receipt after it measures the fit and reads back
the controls. It closes the check project and leaves it in the Resolve library
for inspection. Use `--resolve-app` for a versioned Resolve app bundle.

The local Authoring host and Build read the same private workstation registry
at `~/.local/share/vera/quote-templates`. To use another absolute registry
directory, set `VERA_QUOTE_TEMPLATE_ROOT` in the installer, host and build.
Choose the installed revision with **Quote template…** in the project heading.
EV24 is the initial default. Changing the choice affects new quote uses.
A use already placed or captured in Stash keeps its exact revision.

## Studio 21.2.0 build 6

The standard installer admitted the original synthetic Archive Quote title,
with separate `Name` and `Title` controls, in Studio with Local scripting.
It read back the quote, attribution, citation and italic endpoints through the
bound Fusion graph and measured a 453.6 px panel at 1080p. The control names
and graph identities came from the installed title. The same install command
refused a second asset that omitted the published Title input and returned
`Quote template refused: quote box control Title is missing`. Only Archive
Quote appeared in the project registry after the two attempts.

The ordinary Build CLI placed both templates over a separately authored
synthetic slate at 1920×1080 and 24 fps. Build and structural verification
took 59.55 seconds total, including 6.63 seconds for save, close and reopen.
A second read of the reopened project found:

| V4 record frames | Template | Attribution controls | Citation italic range |
| --- | --- | --- | --- |
| [0, 24) | EV24 | Speaker = Ada Lovelace, Mathematician | 1–9 (Café Nord) |
| [24, 48) | Archive Quote | Name = Avery Chen, Title = Archivist | 1–9 (Café Nord) |

The synthetic check covers editable controls and structural persistence. The
installer's render-queue preflight was added after the Studio run and checked
with an automated refusal test. A separate product limitation surfaced during
fixture setup. Packaging refuses the compiler's warning for a quote linked
directly to an intentional placeholder. The verification fixture used a
separately authored slate.

The team is moving to the next Resolve version. This receipt records the
observed 21.2.0 build 6 results. A later version has its own qualification.
