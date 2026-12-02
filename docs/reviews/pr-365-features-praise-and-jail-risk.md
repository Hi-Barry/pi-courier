On the features themselves: they are genuinely good, and worth landing — the jail just needs a higher bar.

The four groups are not filler:

- The messaging work (typing heartbeat, read receipts, asker mention, empty-turn notice, footer toggle, `/commands`) fixes the "is the bot alive / did it see me" problem in remote sessions. That is the difference between a bridge that feels responsive and one that feels abandoned.
- `mentions-trusted` is the right intersection for public channels: a stranger's @ no longer costs a model call, and a trusted member still wakes it. Reading `m.mentions` also closes the pill-vs-text gap in the inbound direction.
- `verify` is the missing operational piece for E2EE: device signing, cross-signing identity, key-bundle permissions, with `--bootstrap` / `--sign` for the write half. That is real support-cost reduction, not a diagnostic toy.
- The jail is the most valuable one for shared rooms — it is the difference between "don't put the bridge in a public channel" and "you can".

But the jail is also the only one that makes a **security promise**: "outside the root is read-only". It is a fence, not an OS sandbox, so a bypass that reads `~/.ssh` or writes outside is worse than no jail at all — it creates false confidence in exactly the rooms where the guarantee matters. That is why I am holding it to a higher bar than the other three, not because the feature is unwelcome. The remaining list is finite (quoted `cd`, `pushd`, `eval`, `cd -P/--`, `/dev/null`), and once those are closed it is ready.

Plan remains: land messaging → mentions-trusted → verify from the split branches; keep the jail last and out of the release until the fence is tight. #365 stays the umbrella. Thanks for the careful reproductions and the tests — every round is much easier to trust when each claim comes with a failing case.