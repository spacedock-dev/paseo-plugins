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

It posts nothing. It fetches Git objects from the public remote into the local repository, and
creates or moves no ref. It reports one line per plugin:

- **Nothing to submit:** the registry pins this release, or something newer.
- **Already submitted:** an issue for this release exists in any spelling the registry's intake
  accepts. If that issue is open, the release is in review. If it was closed and the pin did not
  move, the review was rejected or closed by hand: read why before doing anything.
- **Refused**, and why:
  - another submission or registry pull request for the plugin is still open;
  - the record is not a Git pin of this repository's folder of the same name;
  - the GitHub release is missing, a draft or a prerelease, or its tag is not on `main`;
  - `package.json` at the tag carries another version.
- **Not listed:** a plugin that was never listed is left alone. The first listing is the owner's
  decision, with its categories and media chosen by hand.
- **The issue it would open**, and the exact command to open it.

Only a release **newer than the registry's pin** is ever submitted. The registry also accepts a
commit from `main` or another reference, so its pin can be ahead of the latest tag, and
submitting the tag would then ask it to go back. A pin on one of the plugin's release tags
compares by version, and its commit must also be in the release's history. Any other pin
compares by history alone. When the two cannot be compared, the script refuses rather than
guessing.

An open submission for an older release of the same plugin is refused rather than submitted
beside: two reviews against one record can merge out of order and move the pin back. Ask the
owner whether to close the superseded issue on getpaseo/plugins, then run step 1 again.

## 2. Submit it

Submitting opens a **public issue on getpaseo/plugins under the signed-in GitHub account**
(`gh auth status` names it). Show the person the title and body from step 1 and submit only on
their yes, naming exactly the release they approved:

```bash
node .github/scripts/registry-submit.mjs --submit compass-v0.1.2
```

`--submit` takes release tags, one per plugin, and submits nothing else. It checks everything in
step 1 again and refuses if the release to submit is no longer the tag named, for example because
another release merged in between. Then run step 1 again and ask again.

The title is the plugin's name alone, because the registry saves the issue title as the listing's
name. The body is the form's own Markdown, with the categories the listing already has. If the
script refuses to keep the categories (the registry retired one, or the form would change the
main category), submit through the form by hand instead and say why.

## 3. Follow it to the listing

The intake bot comments on the issue within a minute with a review pull request. If it has not
after half an hour (its fallback schedule), say so and link the issue. A reviewing agent then
inspects the release. Measured reviews took from about 20 minutes to about 22 hours, so do not
wait in the session:

1. Report the issue and the review pull request's links.
2. Schedule or hand back a follow-up to read the outcome:

   ```bash
   gh issue view <n> -R getpaseo/plugins --comments
   ```

When the review passes, the bot says on the issue that it is reviewed, approved and merged. The
registry's Publish workflow then has to run, and installs and `paseo plugin update --check` can
take up to ten more minutes to see the new pin, because the registry is served through a cache.
Confirm the pin itself:

```bash
gh api repos/getpaseo/plugins/contents/plugins/spacedock-dev/<plugin>.json --jq .content \
  | base64 -d | jq '{tag: .artifact.tag, commit: .artifact.commit, status: .review.status}'
```

If the review fails, its notes on the pull request say why. Fix the plugin here, release again,
and submit the new release; do not resubmit the failed tag.
