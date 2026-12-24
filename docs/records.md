# Public records

Every decision, change record and plan is published as it is, and what stays private is named.

The decisions, the change records, the process, the architecture, the capability records and the plans are published as they are: copied verbatim from the repositories that hold them, never rewritten for the site, and listed in a manifest that says exactly what was published.

[Browse the public records](https://onecrewos.com/records/index.html).

## What publishes

| Group | Source | What it holds |
| --- | --- | --- |
| Decisions, process, architecture, capabilities | `.docs/` | The ADRs, the decision log, the feature records and the process docs |
| Change records | `.changes/` | One record per task: the problem, the options, the change and what was verified |
| Plans and research | `.todo/` | The engineering plan, its phases and its research notes |

## What stays private

Paid-module internals, platform internals, credentials, personal data, material under an NDA, raw finance books, and the commercial launch checklist. The full exclusion list is on the [records page](https://onecrewos.com/records/index.html#private), and the build refuses a file that holds what looks like a credential instead of publishing it quietly trimmed.
