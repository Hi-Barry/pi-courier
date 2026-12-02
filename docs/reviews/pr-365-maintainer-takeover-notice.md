Maintainer note: we're taking the remaining mechanical finish so this work can land.

Plan: sync each branch with `develop` (`25604fa`, which now includes #376), add the two Windows `skipIf`s on #375, resolve #373's conflicts with #376, and merge in the order **#375 → #374 → #373 → guard**. The order is chosen from the merge previews: #374 and #375 update cleanly in either order, while #373 is the only one that conflicts with #376, so it goes last and is resolved once.

We will only **add** merge and fix commits. No rebase, no squash, no force-push — your commits, authorship and commit messages stay exactly as they are, and the final history will show them. If you would rather keep any branch yourself, say so and we will leave that one to you.

Thanks — the feature work is yours; this is just the develop sync and the remaining guard tightening.