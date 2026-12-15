---
name: paseo-registry
description: Use right after a plugin release is created in paseo-plugins (a Release Please pull request merged), or when a plugin's listing on paseo.sh/plugins shows an older version than its latest release. Submits the new release to the Paseo registry, getpaseo/plugins, and follows it until the listing updates.
---

# paseo-registry

The Paseo registry updates npm plugins on its own and **never updates a Git plugin**. Every
release of a plugin in this repository has to be submitted again through getpaseo/plugins'
"Submit a plugin" form, pinned to the new tag. Until that happens, paseo.sh/plugins and
`paseo plugin update` keep serving the last version that was submitted. Compass 0.1.1 and 0.1.2
both shipped without a submission and the listing stayed on 0.1.0.

`.github/scripts/registry-submit.mjs` does the mechanical part. This skill wraps it with the
two things a script should not decide alone: whether to post a public issue under someone's
account, and whether the registry's review went through.

## 1. See what is behind

From the repository root, on an up-to-date `main`:

```bash
node .github/scripts/registry-submit.mjs            # every released plugin
node .github/scripts/registry-submit.mjs compass    # or name one
```

It reports one line per plugin: nothing newer than the pin, already submitted (with the issue),
not listed, not ready, or the issue it would open. It writes nothing.

Only a release **newer than the registry's pin** is ever submitted. The registry also accepts a
commit from `main` or another reference, so its pin can be ahead of the latest tag, and
submitting the tag would then ask it to go back. A pin on one of the plugin's release tags
compares by version. Any other pin compares by history: the release must descend from the pinned
commit. When the two cannot be compared, the script refuses rather than guessing. It refuses a release whose GitHub
release is missing, a draft or a prerelease, whose tag is not on `main`, or whose
`package.json` at the tag carries another version.

A plugin that was never listed is left alone: the first listing is the owner's decision, with its
categories and media chosen by hand.

## 2. Submit it

Submitting opens a **public issue on getpaseo/plugins under the signed-in GitHub account**
(`gh auth status` names it). Show the person the title and body from step 1 and submit only on
their yes:

```bash
node .github/scripts/registry-submit.mjs compass --submit
```

The body is the form's own Markdown, with the categories the listing already has. If the
script refuses to keep the categories (the registry retired one, or the form would change the
main category), submit through the form by hand instead and say why.

Rerunning is safe: a tag with a submission issue, open or closed, is never submitted twice.

## 3. Follow it to the listing

Within about half an hour, the registry's intake bot comments on the issue with a review pull
request. A reviewing agent then inspects the release and, when it passes, merges that pull
request and says so on the issue. Watch the issue rather than polling the site:

```bash
gh issue view <n> -R getpaseo/plugins --comments
```

Report the review pull request's link once it exists, and the outcome once it merges. The
listing and `paseo plugin update --check` can take up to ten more minutes to see the new pin,
because the registry is served through a cache. Confirm the pin itself:

```bash
gh api repos/getpaseo/plugins/contents/plugins/spacedock-dev/<plugin>.json --jq .content \
  | base64 -d | jq '{tag: .artifact.tag, commit: .artifact.commit, status: .review.status}'
```

If the review fails, its notes on the pull request say why. Fix the plugin here, release again,
and submit the new release; do not resubmit the failed tag.
