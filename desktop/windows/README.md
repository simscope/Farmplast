# Farmplast Windows installer

`Farmplast-Setup.exe` is a small, per-user Windows installer. It packages the launcher and FP icon, adds Start menu/desktop shortcuts and a Windows uninstall entry, and opens the current Farmplast site in a separate Edge app window (Chrome fallback). Browser, internet access and an authorized Farmplast account are required. Website changes remain server updates; no credentials, sessions, payroll records or browser profiles are included in the package.

The fixed site is `https://msi.tail4626fb.ts.net:10000/`. The installed application uses the current user's existing browser profile. Desktop shortcut is **Farmplast MSI**; Start menu folder is **Farmplast MSI**. The earlier browser-installed PWA is a separate installation.

Build on Windows with the existing .NET Framework compiler:

```powershell
./desktop/windows/Build-Installer.ps1
```

Outputs go to ignored `.private-work/windows-installer`. The installer does not need administrator privileges. It creates `%LOCALAPPDATA%/Programs/Farmplast`, known shortcuts and `HKCU/Software/Microsoft/Windows/CurrentVersion/Uninstall/FarmplastDesktop`; it creates no services, scheduled tasks, autostart, browser extensions or new accounts. Installer and launcher accept closed argument sets; the launcher cannot receive another URL or browser flags.

Installation checks directory ownership, junctions and shortcut/registry collisions. Uninstall removes only the known installed files and shortcuts whose complete target/arguments match. It never removes a nonempty directory recursively, and it preserves browser data and the server database. To release the running uninstaller, removal runs from a temporary copy; that one temporary executable can remain for normal Windows TEMP cleanup.

Version 1.0.1 uses English setup, launcher messages, dialogs and shortcuts, including on Windows with another display language. Upgrading removes the former Russian uninstall shortcut only when its target and arguments identify this installation.

The package is unsigned. Recipients can see an unknown-publisher warning; no certificate or signing identity is bundled or invented. It is intended for Windows 10/11 with Edge/Chrome; the package was installed, launched, removed and reinstalled on the owner's Windows 11 computer. An iPhone uses the existing Safari Add to Home Screen flow, not this EXE.

Verification on 8 December 2026:

- Framework/C#5 builds, embedded-payload validation and launcher diagnostics passed; 16 launcher checks covered fixed URL/arguments, browser selection and missing-browser behavior.
- The real native installer created the application, Start menu/desktop shortcuts and HKCU uninstall entry. The launcher opened the public MSI site in a separate Edge window without an address bar.
- Real uninstall removed the application, its shortcuts and uninstall entry; the existing Edge page and other browser installation remained.
- The final installer was reinstalled and launched. The EXE inside the ZIP and installed setup matched the delivered EXE by SHA-256.

No MSI server configuration, employee data, payroll data or user accounts were changed by building/testing this installer.
