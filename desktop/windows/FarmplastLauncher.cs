using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("Farmplast")]
[assembly: AssemblyDescription("Farmplast desktop application launcher")]
[assembly: AssemblyCompany("Farmplast")]
[assembly: AssemblyProduct("Farmplast")]
[assembly: AssemblyVersion("1.0.1.0")]
[assembly: AssemblyFileVersion("1.0.1.0")]
[assembly: ComVisible(false)]

internal static class FarmplastLauncher
{
    internal const string ApplicationUrl = "https://msi.tail4626fb.ts.net:10000/";
    internal const string LaunchArguments = "--app=" + ApplicationUrl + " --no-first-run";

    // Arguments are a closed set. No URL, profile, or browser flags are accepted.
    internal static int ArgumentMode(string[] arguments)
    {
        if (arguments == null || arguments.Length == 0) return 0;
        return arguments.Length == 1 && arguments[0] == "--diagnostics" ? 1 : -1;
    }

    internal static string[] BrowserCandidates(string programFiles, string programFilesX86, string localAppData)
    {
        var candidates = new List<string>();
        var roots = new[] { programFiles, programFilesX86, localAppData };
        // Prefer Edge in every supported installation location before Chrome.
        foreach (var browser in new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" })
        {
            foreach (var root in roots)
            {
                if (String.IsNullOrWhiteSpace(root) || !Path.IsPathRooted(root)) continue;
                var candidate = Path.GetFullPath(Path.Combine(root, browser));
                if (!candidates.Exists(path => String.Equals(path, candidate, StringComparison.OrdinalIgnoreCase)))
                    candidates.Add(candidate);
            }
        }
        return candidates.ToArray();
    }

    internal static string ResolveBrowser(string[] candidates, Func<string, bool> fileExists)
    {
        foreach (var candidate in candidates)
            if (fileExists(candidate)) return candidate;
        return null;
    }

    private static string FindBrowser()
    {
        return ResolveBrowser(BrowserCandidates(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)), File.Exists);
    }

    [STAThread]
    private static int Main(string[] arguments)
    {
        int mode = ArgumentMode(arguments);
        if (mode < 0)
        {
            EnglishDialogs.Error("Unknown launch options. Open Farmplast using its normal shortcut.");
            return 2;
        }

        string browser = null;
        try { browser = FindBrowser(); }
        catch { /* A failed lookup is reported without disclosing local paths. */ }

        if (mode == 1)
        {
            string name = browser == null ? "null" :
                (String.Equals(Path.GetFileName(browser), "msedge.exe", StringComparison.OrdinalIgnoreCase) ? "\"Edge\"" : "\"Chrome\"");
            try
            {
                Console.WriteLine("{\"application\":\"Farmplast\",\"version\":\"1.0.1.0\",\"url\":\"" +
                    ApplicationUrl + "\",\"browser\":" + name + ",\"available\":" +
                    (browser == null ? "false" : "true") + "}");
            }
            catch (IOException) { /* A detached WinExe may have no standard output. */ }
            return browser == null ? 2 : 0;
        }

        if (browser == null)
        {
            EnglishDialogs.Error("Farmplast requires Microsoft Edge or Google Chrome. Install one of these browsers, then open Farmplast again.");
            return 2;
        }

        try
        {
            // Use the browser's existing default profile. Each recipient signs in
            // independently; this launcher contains no account or session data.
            var start = new ProcessStartInfo
            {
                FileName = browser,
                Arguments = LaunchArguments,
                WorkingDirectory = Path.GetDirectoryName(browser),
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var process = Process.Start(start))
                if (process == null) throw new InvalidOperationException();
            return 0;
        }
        catch
        {
            EnglishDialogs.Error("Farmplast could not open. Check that Microsoft Edge or Google Chrome can start, then try again.");
            return 3;
        }
    }
}
