# Running the sign-in probe

It answers one question on one PC: does Google's sign-in refuse Quartz without the fix, and not refuse it
with the fix? What each result means is at the top of `probe.js`.

Run it in PowerShell, on the PC where the refusal was seen, in the signed-in desktop session. It needs Git,
Node, about 3 GB of free memory, and the patch file (copy the file itself; pasted text can lose line endings).
The running Quartz can stay open: nothing here changes its clone's branch, files or `node_modules`.

## 1. Two folders (a few minutes, mostly downloads)

Start in the Quartz clone. Put the patch file's full path in the first line.

```powershell
$patch = "<full path to signin.patch>"
git worktree add --detach ..\quartz-probe\before 46e022e
git worktree add --detach ..\quartz-probe\after 46e022e
git -C ..\quartz-probe\after -c user.name=probe -c user.email=probe@localhost am $patch
git -C ..\quartz-probe\after rev-parse "HEAD^{tree}"
```

The last line must print the tree id that came with the patch. If it doesn't, stop. Then:

```powershell
cd ..\quartz-probe\before; npm.cmd ci
cd ..\after; npm.cmd ci
node tools\signin-probe\probe.js --before=..\before --after=. --check
```

`--check` starts nothing. It must end with `signin-probe: the folders are ready, nothing was started`.

## 2. The probe (about 5 minutes, an estimate; it stops itself after 15)

```powershell
node tools\signin-probe\probe.js --before=..\before --after=. --out=..\out
```

Give the shell at least 17 minutes before it may cut the command off. Run it once: a second run is more
sign-in tries from the same address. It opens at most 2 tries a side on Google and 1 a side on Twitch and
Modrinth, off-screen and muted, with made-up names on throwaway profiles.

Send back everything it printed and the `..\out` folder (one screenshot per try, `results.json`). Judge it by
the `VERDICT` lines and the last line, which starts with `signin-probe:`, not by the exit code.

On Modrinth, `CAPTCHA` is the expected answer: its Cloudflare box wants a person, so the probe types nothing
and never clicks it. `requests` in `results.json` lists every request to the site's own hosts with the page
that asked and the User-Agent sent. Plain Chrome is right for iframes and workers there, and for what they
fetch; a fetch from the sign-in page itself should name Quartz.

| Google verdict | Meaning |
| --- | --- |
| `SUPPORTED` | Refused without the fix, past the email step with it. |
| `BEFORE WAS NOT REFUSED` | The cause is not proven. A passing "after" says nothing. |
| `AFTER IS STILL REFUSED` | The fix is not enough. |
| `MIXED`, `NO ANSWER`, `INVALID` | Nothing is proven; the line says why. |

No verdict shows a finished sign-in. Only the user can check that, by hand, in the fixed copy on a throwaway
profile. This opens a normal window, so it is theirs to start:

```powershell
node_modules\electron\dist\Quartz.exe "$PWD" --test-profile --profile-name=signin-by-hand
```

That profile stays signed in at `%TEMP%\browser-test-profile-signin-by-hand` until the folder is deleted.

## 3. Cleanup

The probe closes its own windows and deletes its own profiles. If it was cut off, look for what it left:

```powershell
Get-CimInstance Win32_Process -Filter "Name='Quartz.exe'" | Where-Object { $_.CommandLine -like "*signinprobe-*" } | Select-Object ProcessId, CommandLine
```

End only those, with `Stop-Process -Id <pid>`, never by name: the running Quartz has the same name. Then
delete `%TEMP%\browser-test-profile-signinprobe-*`.

Back in the Quartz clone, when the results have been sent:

```powershell
git worktree remove ..\quartz-probe\before
git worktree remove ..\quartz-probe\after
```

If one says the folder could not be deleted, delete that folder and run `git worktree prune`. Delete
`..\quartz-probe\out` last.
