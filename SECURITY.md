# Security

## Reporting a vulnerability

Report it privately: on the repository's **Security** tab, choose **Report a vulnerability**. Do not open a public
issue and do not include real secrets in the report.

Say what you did, what happened, what you expected, your operating system and `onecrew --version`.

## What onecrew does with your machine

- It runs the scripts your projects declare, with your user's permissions, when you start or test them.
- A repository can also name commands for its checks, in `.onecrew/standards.json`. In a clone, none of those runs, from
  `onecrew standards check`, a hook or a background check, until you have read them and allowed them once with
  `onecrew trust`. A changed command asks again. The yes is kept in onecrew's data folder on your computer, so a clone
  cannot bring its own. In CI, set `ONECREW_TRUST=1`. `onecrew look` runs nothing at all.
- Its settings, logs and process records stay on your machine, outside your repositories.
- It stores no password, API key or provider login. Git and GitHub go through your own `git` and `gh`.
- Text from issue trackers is treated as untrusted data.

## Limits

This software has not had an independent security review. Only the latest version is fixed.
