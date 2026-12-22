---
name: paseo-plugin-lessons
description: Use when writing, changing, fixing or reviewing the code of a Paseo plugin in this repository. Lists the faults that reached a review or a user before and that no automated check catches yet, each with the incident behind it.
---

# Paseo plugin lessons

For how a plugin is built, read Paseo's own plugin documentation. This page holds only what went wrong in Session Credentials and Spacedock Review and is easy to repeat.

1. **Wait for the host's state to change, never for a fixed time.** Saving a setting settles before the screen receives the new document. Session Credentials waited 50 ms after a save, and an edit made right after another was lost. Compare the revision until it moves, with an upper limit.
2. **Show people fixed sentences, never another program's output.** An error from a command, a parser or a service can quote its input. In Session Credentials, a JSON parse error could have carried imported secrets into the settings screen.
3. **Keep secrets out of query and mutation inputs and results.** The cache outlives the screen that filled it. Session Credentials kept imported values for five minutes after the dialog closed. Keep them in component state, read them inside `mutationFn` and pass nothing to `mutate`. Set `gcTime: 0` where an input or a result could still hold one.
4. **Try the change in a real Paseo, and on a phone when it has a screen.** Unit tests replace the host, the operating system and the keyboard, which is where these were:
   - The 1Password command ignored values that Node sent over its usual stdin, and read them only from a real pipe.
   - The approval window ignored Escape.
   - The phone keyboard covered Spacedock Review's comment composer.

## Keeping this page short

- Whoever closes an accepted review finding that could happen again adds a test for it. Only when no test can catch it, add a line here with its incident, in the same pull request or the next one.
- Remove a line when a test, a lint rule or Paseo itself makes the fault impossible.
- This repository is public. Describe the technical fault only: no names, customers or private links.
