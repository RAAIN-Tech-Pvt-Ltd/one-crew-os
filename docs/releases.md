# Releases, from plan to production

Version, cutoff, candidate, tests, go or no-go, tag, deploy, smoke test, rollback, hotfix, feature flags and delivery measures.

The same careful order every time, with the repetitive parts done for you. The release is recorded in your repository,
so it does not live in your head. At any point, `onecrew release next` names the one thing to do.

## A release

```
onecrew release plan                 works out the version from your commits
onecrew release run                  does what needs no decision: candidate, test, staging deploy and smoke
onecrew release approve "<why>"      your go or no-go
onecrew release publish --push       tags exactly what was tested and approved
onecrew release deploy production
onecrew release smoke production
onecrew release finish
```

| Stage | What happens | What it protects against |
| --- | --- | --- |
| plan | next version from [Conventional Commits](https://www.conventionalcommits.org): breaking, feature, else patch | guessing the number |
| cut | `release/<version>` branch, when `branch` is true | late features slipping in |
| candidate | version files and CHANGELOG committed; that commit is the candidate | a changelog written from memory |
| test | your check runs on the candidate and nothing else | testing different files from what ships |
| approve | a person's go, of that commit; refused inside an agent session | an agent shipping by itself |
| publish | the tag is placed on the approved commit | tagging the wrong commit |
| deploy, smoke | your commands, recorded; production asks first | forgetting to check what went live |
| rollback | your command, with the reason | an undocumented rollback |

A change after the candidate means a new candidate. Release records are in the work folder (`releases/`): commit them.

## Which number

`onecrew release guide` explains it and says which scheme suits the project.

| Number | Meaning |
| --- | --- |
| 0.1.0, 0.2.0 | before the first release you promise to keep working |
| 1.0.0 | the first stable release |
| 1.0.1, 1.1.0, 2.0.0 | a fix, something new, something that breaks what people do |
| 2026.12.0 | a date version, for a hosted service: set `"scheme": "calver"` under `release` |

`release plan` says so when a number is unusual, and refuses one that is not after the last release.

## Hotfix

```
onecrew release hotfix            from the last released tag (or name one), on hotfix/<next patch>
(commit the smallest fix with its test)
onecrew release candidate
onecrew release run
```

Then approve, publish and deploy as above. `release status` keeps reminding you until the fix is merged back, so the
next release does not lose it.

## Say how you deploy

In `.onecrew/standards.json`. onecrew runs your commands; it hosts nothing.

```
"release": {
  "branch": false,
  "check": "onecrew standards check --tier full",
  "environments": [
    { "name": "staging", "deploy": "npm run deploy:staging", "smoke": "npm run smoke:staging" },
    { "name": "production", "deploy": "npm run deploy:prod", "smoke": "npm run smoke:prod", "rollback": "npm run rollback:prod" }
  ]
}
```

Without commands, you deploy by hand and `release deploy <env>` records it. `production` (or any environment with
`"approval": true`) needs a published, approved release and a person. `versionFiles` defaults to `package.json`,
`pyproject.toml` or `VERSION`; `base`, `tagPrefix` can be set too.

| Rollout style | How to express it |
| --- | --- |
| blue-green | environments `green` (deploy and smoke the idle side) then `production` (its deploy switches traffic; its rollback switches back) |
| canary | environments `canary` then `production`, with a smoke command that reads your error rate |
| open or closed to users | a feature flag, below |

## Feature flags

```
onecrew flag add new-checkout "The new checkout page" --remove-by 2027-03-01
onecrew flag on new-checkout staging
onecrew flag on new-checkout production      asks; refused inside an agent session
onecrew flag off new-checkout production     close it without a deploy of new code
onecrew flag check                           overdue flags, and flags no code mentions
```

Flags are a committed file, `.onecrew/flags.json`. Your application reads it, so a change reaches users when that
file does. For switching at run time without a deploy, use a flag service.

## What it gives you

```
onecrew release metrics [--days 90]
```

| Measure ([DORA](https://dora.dev/guides/dora-metrics/)) | Computed from |
| --- | --- |
| deployment frequency | recorded production deployments |
| change lead time | median time from each commit to its production deployment |
| change fail rate | deployments followed by a failed smoke test, a rollback or a hotfix |
| failed deployment recovery time | from the failure to the next good deployment |
| deployment rework rate | share of deployments that were hotfixes |

These are your numbers from your records, shown as `missing` until there is something to compute. A few deployments are
not a trend. They show whether the habit is paying off; they do not promise that it will.

> Unverified: tested with stand-in commands in temporary repositories; no real deployment or push has been made with
> it.
