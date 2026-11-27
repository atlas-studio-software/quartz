Quartz VERSION for Windows 11 (x64).

**Install:** download `Quartz-Setup.exe` below and run it. It installs for your user only, into
`%LOCALAPPDATA%\Programs\Quartz`, with no administrator prompt, and adds Quartz to the Start Menu.

<!-- unsigned -->
**Windows SmartScreen will warn** ("Windows protected your PC"), because the installer is not
code-signed. Click **More info**, check that the app is `Quartz-Setup.exe`, then **Run anyway**.

Your browser may also warn that `Quartz-Setup.exe` isn't commonly downloaded. That warning is for
files Microsoft doesn't know well yet; it's different from a warning that a file might be malicious.
If you ever see that one, don't open the file, and tell us on
[GitHub issues](https://github.com/atlas-studio-software/quartz/issues) instead.

**If Smart App Control is on** (Windows 11), Windows blocks `Quartz-Setup.exe` with no Run anyway,
because the installer isn't signed, and Microsoft says there's no way to allow a single app. Turning
Smart App Control off is your choice; Microsoft explains it, and when it can be turned back on,
[here](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003).
If it's turned on again later, it blocks Quartz too, since Quartz itself isn't signed either.
<!-- end -->
<!-- signed -->
**Code-signed:** `Quartz-Setup.exe` is signed, and Windows names its publisher as SignPath
Foundation. Free code signing provided by SignPath.io, certificate by SignPath Foundation. If
SmartScreen still warns, click **More info**, check that publisher, then **Run anyway**. See the
[code signing policy](https://github.com/atlas-studio-software/quartz#code-signing-policy).
<!-- end -->

**Updates:** Quartz checks this page's latest release and, when a newer one is out, offers
"Download the installer". Run the new installer over the old copy: your tabs, logins and settings stay.

**Uninstall:** Settings > Apps > Installed apps > Quartz > Uninstall. Your profile in
`%APPDATA%\Quartz` is kept; delete that folder too to remove everything.

**Protected video (Widevine):** this build is not signed for streaming services, so Netflix,
Disney+, Prime Video and similar refuse to play in it. Quartz says so on those sites, with an
"Open in Edge" button.

Claude tabs need [Claude Code](https://docs.anthropic.com/en/docs/claude-code) installed.

Source: this release's commit, GPL-3.0-only. Running from a git clone still works as before (see the README).
