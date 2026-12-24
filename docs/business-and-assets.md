# Business and digital assets

Product, market, pricing, finance, fundraising, pilots, evidence, brand assets and your website, managed beside your code.

A founder runs more than code. onecrew treats the company knowledge, the brand assets and the website as first-class companions of the code repository, with the same discipline.

## Business

The business companion is a repository of plain markdown: one folder per product (status, product, problem, market, pricing, finance, fundraising, evidence, decisions, research, templates) plus company-wide documents. onecrew understands that layout and checks it.

| Command | Does |
| --- | --- |
| `biz` | each product: its stage, decisions **awaiting a decision**, research, finance models, templates, data-room readiness, and how many items are marked **missing** |
| `biz decisions [product] [--proposed]` | the decision log |
| `biz dataroom <product>` | each item of the fundraising checklist and whether it is ready |
| `biz check` | the repository's own writing rules (below) |
| `biz new product <slug>` | a product folder with an honest status page |
| `biz new decision <product> "<title>"` | the next numbered decision record, **Proposed**, listed in the index |
| `biz new research <product> "<title>"` | a dated research record |
| `biz models`, `biz run <product> [model]` | run a finance model (a script in `finance/`) as a supervised job |
| `biz templates`, `biz fill <file> Key=Value ...` | fill outreach and pilot templates; unfilled placeholders are reported, never guessed |

### The writing rules `biz check` enforces

Lowercase kebab-case file names; every document has an owner, a status and a last-reviewed date; every number is sourced or labeled an assumption; what is not known is written **missing**, never invented; decisions are numbered records with a status, listed in an index, and never rewritten once accepted; research is dated and not edited afterwards; no agent signatures; no broken links. Documents not reviewed for a configurable number of days are listed as stale.

The layout is a default, not a requirement: `products/` (or `product/`) and `company/` are looked for, and the checks apply to whatever follows the same conventions.

## Digital assets

The visuals companion holds brand marks, icons, videos and other assets. `onecrew assets` inventories it: brands and their kinds, icons, videos by product and kind (and which are still empty), file types, and the newest asset. If it is a rendering project with scripts, it runs as a project: `start visuals`, `task visuals render`.

## Website

The website companion is managed like any other project: its scripts are discovered, it can start with the rest of your workspace, and its repository status shows in `onecrew repos`.

## Names and layout

Companions are found next to the code under common names, or as folders inside it, or wherever you point; see [Guided setup](setup.md).

## What it does not do

It does not replace accounting, billing, a CRM or an issue tracker. Those stay external integrations; onecrew keeps the decisions, evidence and models that explain them.

## Make a brand from a name

You do not need a designer to start. From a name, a line of text and a colour:

```
onecrew assets concepts --name "My Product"      # see each symbol, choose by eye
onecrew assets init --name "My Product" --tagline "What it does" --color "#0e7490" --symbol lanes \
  --point "First thing it does" --point "Second thing"
onecrew assets export                            # PNG and ICO
onecrew assets video                             # a short silent video of your points
```

You get logos, lockups, favicon, app icon, link and profile images, colours, a usage guide and a preview page, in your
visuals folder (`brand-kit/<name>/`, or `products/<name>/` when that repository checks its own brand kit). Setup offers
this when the visuals folder is empty. Change `brand.json` and run `onecrew assets update`; files you edited are kept.

| Needs | For |
| --- | --- |
| nothing | all the SVG files |
| Chrome or Edge on the computer | PNG, ICO and video |

What it is not: a designer's work or a trademark search. The video is a titled sequence of your own points, with no
sound, footage or narration.

## Checking a brand kit, drafts and agent candidates

```
onecrew assets draft --name "Orbit Labs"        a first draft from a name; the colour is taken from the name
onecrew assets check [--images]                 is the kit fit to ship?
onecrew assets brief "A planner for small agencies" --agent "<command>"
```

`assets check` fails when a file the kit should have is missing or empty, when an SVG is not an SVG, or when anything is still a placeholder: `TODO`, `TBD`, `lorem ipsum`, `{{...}}`, "your name here", and the line `Tell people what it does in one line` that a new kit starts with. A draft therefore cannot pass until you write your own line. With `--images` it also requires every exported size: favicons at 16, 32, 48 (inside the ICO), 180, 192 and 512 pixels, the 512 logo, the 1024 app icon, the 400 avatar and the three social images (1200x630, 1500x500, 1584x396), each checked against the size in its PNG header. The result lists whether the terminal, website and installer sets are ready.

The same name always gives the same draft. `assets brief` hands your brief to an agent command (the prompt on its standard input, JSON on its standard output), keeps the prompt and the answer in `candidates/`, and draws each valid candidate as its own kit there. A candidate with a bad colour, an unknown symbol or a placeholder is refused and the reason is shown. Nothing is used until you promote one with `assets update`. Not done: a designer's review, a trademark or name search, and checking the exported images by eye.
