# Falkbuilt Flight: A Calgary Dog Launch

```
        *                  ___                         *
                      _.-'`   `'-._
                   .-'             '-.__
         *        /                     '(@)      *
                 /_______________________\
                (_________________________)
             .--.\                       /.--.
            /    \\    o           o    //    \       *
           |      ||         ___         ||      |
            \    / |        (___)        | \    /
             '--'  |     \__/ | \__/     |  '--'
    *               \         U         /             *
                     '-._           _.-'
                         '---------'
```

**For the people to play.** Free, in the browser, no install, no sign-up.

### ▶ [Play it now: saafine.github.io/catapult](https://saafine.github.io/catapult/)

## Releasing

The game and the santa dog are published to an S3 bucket set in `release.local.json` (gitignored; copy
`release.local.example.json`). Needs the AWS CLI logged in to that account (`AWS_PROFILE` to pick a profile).

| Command | What it does |
| --- | --- |
| `npm run release:dry` | Shows what `release` would upload |
| `npm run release` | Builds the game and uploads it as `santa/<build>.html` with its music in `santa/assets/` (named by content hash), plus the dog frame as `santa/santa-dog/<hash>.html`. All cached forever; never overwrites a release. Prints both URLs |
| `npm run promote:dry <build>` | Shows what `promote` would copy |
| `npm run promote <build>` | Makes an uploaded build the live game at `santa/index.html` (the URL players open and bookmark; browsers re-check it on every load, so players always get the promoted build). Open tabs reload into it on the title screen. Promote an older build to roll back |

A new dog frame needs its URL updated in the host page (it is pinned there). A new game build only needs `promote`.
