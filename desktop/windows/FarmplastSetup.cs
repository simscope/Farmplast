using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Farmplast Setup")]
[assembly: AssemblyProduct("Farmplast")]
[assembly: AssemblyCompany("Farmplast")]
[assembly: AssemblyVersion("1.0.1.0")]
[assembly: AssemblyFileVersion("1.0.1.0")]

internal static class FarmplastSetup
{
    internal const string Site = "https://msi.tail4626fb.ts.net:10000/";
    private const string MarkerText = "FARMPLAST_DESKTOP_V1";
    private const string RegistryPath = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\FarmplastDesktop";
    internal static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Farmplast");
    internal static readonly string AppFile = Path.Combine(Root, "Farmplast.exe");
    private static readonly string SetupFile = Path.Combine(Root, "Farmplast-Setup.exe");
    private static readonly string IconFile = Path.Combine(Root, "Farmplast.ico");
    private static readonly string MarkerFile = Path.Combine(Root, "farmplast.install");
    private static readonly string Menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Farmplast MSI");
    private static readonly string DesktopLink = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Farmplast MSI.lnk");
    private static readonly string AppLink = Path.Combine(Menu, "Farmplast.lnk");
    private static readonly string RemoveLink = Path.Combine(Menu, "Uninstall Farmplast.lnk");
    // Preserve upgrade compatibility without showing the former shortcut name.
    private static readonly string LegacyRemoveLink = Path.Combine(Menu, "Удалить Farmplast.lnk");

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            if (args.Length == 1 && args[0] == "--verify-package")
            {
                byte[] app = Resource("Farmplast.exe");
                byte[] icon = Resource("Farmplast.ico");
                if (app.Length < 2048 || app[0] != 77 || app[1] != 90 || icon.Length < 22 || icon[2] != 1) throw new InvalidDataException("Invalid package resources.");
                using (SHA256 hash = SHA256.Create())
                    Console.WriteLine("Farmplast package OK; launcher SHA256=" + BitConverter.ToString(hash.ComputeHash(app)).Replace("-", ""));
                return 0;
            }
            if (args.Length == 1 && args[0] == "--uninstall") return BeginRemoval();
            if (args.Length == 2 && args[0] == "--remove-worker")
            {
                int parent;
                if (!Int32.TryParse(args[1], out parent) || parent < 1) return 2;
                return Remove(parent);
            }
            if (args.Length != 0) return 2;
            Application.Run(new SetupForm());
            return 0;
        }
        catch
        {
            EnglishDialogs.Error("Farmplast setup could not finish. Close any other Farmplast setup window and try again.");
            return 1;
        }
    }

    private static byte[] Resource(string name)
    {
        using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (MemoryStream output = new MemoryStream())
        {
            if (input == null) throw new InvalidDataException("Missing package resource.");
            input.CopyTo(output);
            return output.ToArray();
        }
    }

    // No recursive removal is used. Reject directory junctions before any file mutation.
    private static void AssertRoot()
    {
        string expected = Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Farmplast"));
        if (!String.Equals(Path.GetFullPath(Root), expected, StringComparison.OrdinalIgnoreCase)) throw new IOException("Unexpected install path.");
        for (DirectoryInfo dir = new DirectoryInfo(Root); dir != null; dir = dir.Parent)
            if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Install path contains a junction.");
        if (File.Exists(MarkerFile) && (File.GetAttributes(MarkerFile) & FileAttributes.ReparsePoint) != 0) throw new IOException("Install marker is a link.");
        if (Directory.Exists(Root) && (!File.Exists(MarkerFile) || File.ReadAllText(MarkerFile).Trim() != MarkerText))
            throw new IOException("Install directory belongs to another application.");
    }

    private static void WriteAtomic(string destination, byte[] data)
    {
        if (!String.Equals(Path.GetDirectoryName(Path.GetFullPath(destination)), Path.GetFullPath(Root), StringComparison.OrdinalIgnoreCase)) throw new IOException("Unexpected payload path.");
        if (File.Exists(destination) && (File.GetAttributes(destination) & FileAttributes.ReparsePoint) != 0) throw new IOException("Unexpected payload link.");
        string temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(temporary, data);
            if (File.Exists(destination)) File.Replace(temporary, destination, null);
            else File.Move(temporary, destination);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private static bool OwnedLink(string path, string target, string arguments)
    {
        if (!File.Exists(path)) return false;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(path);
        return String.Equals((string)link.TargetPath, target, StringComparison.OrdinalIgnoreCase) && (string)link.Arguments == arguments;
    }

    private static void Link(string path, string target, string arguments)
    {
        if (File.Exists(path) && !OwnedLink(path, target, arguments)) throw new IOException("Shortcut belongs to another application.");
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(path);
        link.TargetPath = target;
        link.Arguments = arguments;
        link.WorkingDirectory = Root;
        link.Description = "Farmplast - shared employees, payroll and equipment";
        link.IconLocation = IconFile;
        link.Save();
    }

    internal static void Install(bool desktop)
    {
        AssertRoot();
        using (RegistryKey existing = Registry.CurrentUser.OpenSubKey(RegistryPath))
            if (existing != null && !String.Equals((string)existing.GetValue("InstallLocation"), Root, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Uninstall registry entry belongs to another application.");
        // Check collisions before writing the payload or registry.
        foreach (string candidate in new string[] { AppLink, RemoveLink })
            if (File.Exists(candidate) && !OwnedLink(candidate, candidate == AppLink ? AppFile : SetupFile, candidate == AppLink ? "" : "--uninstall"))
                throw new IOException("Start menu shortcut collision.");
        if (desktop && File.Exists(DesktopLink) && !OwnedLink(DesktopLink, AppFile, "")) throw new IOException("Desktop shortcut collision.");
        if (Directory.Exists(Menu) && (File.GetAttributes(Menu) & FileAttributes.ReparsePoint) != 0) throw new IOException("Start menu junction.");
        Directory.CreateDirectory(Root);
        WriteAtomic(MarkerFile, System.Text.Encoding.UTF8.GetBytes(MarkerText));
        WriteAtomic(AppFile, Resource("Farmplast.exe"));
        WriteAtomic(IconFile, Resource("Farmplast.ico"));
        string self = Assembly.GetExecutingAssembly().Location;
        if (!String.Equals(Path.GetFullPath(self), Path.GetFullPath(SetupFile), StringComparison.OrdinalIgnoreCase)) WriteAtomic(SetupFile, File.ReadAllBytes(self));
        Directory.CreateDirectory(Menu);
        Link(AppLink, AppFile, "");
        Link(RemoveLink, SetupFile, "--uninstall");
        if (OwnedLink(LegacyRemoveLink, SetupFile, "--uninstall")) File.Delete(LegacyRemoveLink);
        if (desktop) Link(DesktopLink, AppFile, "");
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegistryPath))
        {
            key.SetValue("DisplayName", "Farmplast");
            key.SetValue("DisplayVersion", "1.0.1");
            key.SetValue("Publisher", "Farmplast");
            key.SetValue("DisplayIcon", IconFile);
            key.SetValue("InstallLocation", Root);
            key.SetValue("UninstallString", "\"" + SetupFile + "\" --uninstall");
            key.SetValue("URLInfoAbout", Site);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    private static int BeginRemoval()
    {
        AssertRoot();
        if (!EnglishDialogs.Confirm("Remove Farmplast from this computer? The shared server database and browser sign-in data will be kept.", "Uninstall Farmplast")) return 0;
        string worker = Path.Combine(Path.GetTempPath(), "Farmplast-Uninstall-" + Guid.NewGuid().ToString("N") + ".exe");
        File.Copy(Assembly.GetExecutingAssembly().Location, worker, false);
        Process.Start(new ProcessStartInfo(worker, "--remove-worker " + Process.GetCurrentProcess().Id) { UseShellExecute = false });
        return 0;
    }

    private static int Remove(int parentId)
    {
        string self = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
        if (!String.Equals(Path.GetDirectoryName(self), Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase) || !Path.GetFileName(self).StartsWith("Farmplast-Uninstall-", StringComparison.Ordinal)) return 2;
        try
        {
            using (Process parent = Process.GetProcessById(parentId))
            {
                if (!String.Equals(parent.MainModule.FileName, SetupFile, StringComparison.OrdinalIgnoreCase) && !String.Equals(parent.MainModule.FileName, Assembly.GetExecutingAssembly().Location, StringComparison.OrdinalIgnoreCase))
                {
                    // The user may have run --uninstall from the distributed setup.
                    if (!String.Equals(Path.GetFileName(parent.MainModule.FileName), "Farmplast-Setup.exe", StringComparison.OrdinalIgnoreCase)) return 2;
                }
                if (!parent.WaitForExit(15000)) throw new IOException("Uninstaller parent is still running.");
            }
        }
        catch (ArgumentException) { /* Parent already exited. */ }
        AssertRoot();
        if (OwnedLink(AppLink, AppFile, "")) File.Delete(AppLink);
        if (OwnedLink(RemoveLink, SetupFile, "--uninstall")) File.Delete(RemoveLink);
        if (OwnedLink(LegacyRemoveLink, SetupFile, "--uninstall")) File.Delete(LegacyRemoveLink);
        if (OwnedLink(DesktopLink, AppFile, "")) File.Delete(DesktopLink);
        foreach (string file in new string[] { AppFile, IconFile, SetupFile, MarkerFile })
        {
            if (File.Exists(file) && (File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) throw new IOException("Unexpected installed file link.");
            if (File.Exists(file)) File.Delete(file);
        }
        if (Directory.Exists(Menu) && Directory.GetFileSystemEntries(Menu).Length == 0) Directory.Delete(Menu, false);
        if (Directory.Exists(Root) && Directory.GetFileSystemEntries(Root).Length == 0) Directory.Delete(Root, false);
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegistryPath))
        {
            if (key != null && String.Equals((string)key.GetValue("InstallLocation"), Root, StringComparison.OrdinalIgnoreCase))
            {
                key.Close();
                Registry.CurrentUser.DeleteSubKey(RegistryPath, false);
            }
        }
        EnglishDialogs.Information("Farmplast has been removed from this computer.");
        return 0;
    }

    private sealed class SetupForm : Form
    {
        private readonly CheckBox desktop = new CheckBox();
        private readonly Button install = new Button();
        private readonly Label detail = new Label();
        private readonly LinkLabel remove = new LinkLabel();
        private bool installed;

        internal SetupForm()
        {
            Text = "Farmplast Setup";
            ClientSize = new Size(570, 390);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Segoe UI", 10);
            BackColor = Color.FromArgb(248, 250, 252);
            using (MemoryStream stream = new MemoryStream(Resource("Farmplast.ico"))) Icon = new Icon(stream);
            Controls.Add(new Label { Text = "Farmplast", Font = new Font("Segoe UI", 27, FontStyle.Bold), ForeColor = Color.FromArgb(2, 8, 23), Location = new Point(30, 25), Size = new Size(500, 55) });
            Controls.Add(new Label { Text = "Windows application", Location = new Point(33, 87), Size = new Size(490, 30) });
            detail.Text = "Employees, payroll and equipment in a separate window.\nShared data for all Farmplast users.\n\nRequires internet access, Microsoft Edge or Google Chrome,\nand your Farmplast account.";
            detail.Location = new Point(33, 135);
            detail.Size = new Size(505, 105);
            Controls.Add(detail);
            desktop.Text = "Create a Farmplast MSI desktop shortcut";
            desktop.Checked = true;
            desktop.Location = new Point(33, 253);
            desktop.Size = new Size(510, 30);
            Controls.Add(desktop);
            remove.Text = "Uninstall Farmplast";
            remove.Location = new Point(33, 348);
            remove.Size = new Size(200, 25);
            remove.Visible = File.Exists(MarkerFile) && (File.GetAttributes(MarkerFile) & FileAttributes.ReparsePoint) == 0 && File.ReadAllText(MarkerFile).Trim() == MarkerText;
            remove.LinkClicked += delegate { BeginRemoval(); Close(); };
            Controls.Add(remove);
            Controls.Add(new Label { Text = FarmplastSetup.Site, Font = new Font("Segoe UI", 9), ForeColor = Color.FromArgb(71, 85, 105), Location = new Point(33, 300), Size = new Size(505, 25) });
            install.Text = "Install";
            install.Location = new Point(305, 339);
            install.Size = new Size(130, 35);
            install.Click += OnInstall;
            Controls.Add(install);
            Button cancel = new Button { Text = "Close", Location = new Point(445, 339), Size = new Size(95, 35), DialogResult = DialogResult.Cancel };
            Controls.Add(cancel);
            AcceptButton = install;
            CancelButton = cancel;
        }

        private void OnInstall(object sender, EventArgs args)
        {
            if (installed) { Process.Start(new ProcessStartInfo(AppFile) { UseShellExecute = false }); Close(); return; }
            install.Enabled = false;
            try
            {
                Install(desktop.Checked);
                installed = true;
                detail.Text = "Farmplast has been installed.\n\nOpen it from your desktop or the Start menu.\nSign in with your Farmplast account.";
                desktop.Enabled = false;
                remove.Visible = true;
                install.Text = "Open";
            }
            catch { EnglishDialogs.Error("Installation could not finish. Close any other Farmplast setup window and try again. Existing shortcuts for other applications have been kept."); }
            finally { install.Enabled = true; }
        }
    }
}
