using System.Drawing;
using System.Windows.Forms;

// Native MessageBox captions follow the Windows language. These buttons remain
// English on every recipient's computer, including Russian-language Windows.
internal static class EnglishDialogs
{
    internal static void Error(string text)
    {
        Show(text, "Farmplast", false, SystemIcons.Error);
    }

    internal static void Information(string text)
    {
        Show(text, "Farmplast", false, SystemIcons.Information);
    }

    internal static bool Confirm(string text, string title)
    {
        return Show(text, title, true, SystemIcons.Question) == DialogResult.Yes;
    }

    private static DialogResult Show(string text, string title, bool confirm, Icon icon)
    {
        using (var dialog = new Form())
        {
            dialog.Text = string.IsNullOrWhiteSpace(title) ? "Farmplast" : title;
            dialog.Icon = icon;
            dialog.Font = SystemFonts.MessageBoxFont;
            dialog.FormBorderStyle = FormBorderStyle.FixedDialog;
            dialog.StartPosition = FormStartPosition.CenterScreen;
            dialog.MaximizeBox = false;
            dialog.MinimizeBox = false;
            dialog.ShowInTaskbar = false;
            dialog.AutoSize = true;
            dialog.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            dialog.RightToLeft = RightToLeft.No;

            var layout = new TableLayoutPanel { AutoSize = true, ColumnCount = 1,
                RowCount = 2, Padding = new Padding(18), Dock = DockStyle.Fill };
            var message = new Label { Text = text ?? "", AutoSize = true,
                MinimumSize = new Size(430, 0), MaximumSize = new Size(430, 0),
                Margin = new Padding(0, 0, 0, 18), UseMnemonic = false };
            var buttons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft, WrapContents = false,
                Margin = new Padding(0) };
            var primary = new Button { Text = confirm ? "Yes" : "OK", AutoSize = true,
                MinimumSize = new Size(88, 30), DialogResult = confirm ? DialogResult.Yes : DialogResult.OK };
            if (confirm)
            {
                var no = new Button { Text = "No", AutoSize = true,
                    MinimumSize = new Size(88, 30), DialogResult = DialogResult.No };
                buttons.Controls.Add(no);
                dialog.CancelButton = no;
            }
            else dialog.CancelButton = primary;
            buttons.Controls.Add(primary);
            dialog.AcceptButton = primary;
            layout.Controls.Add(message, 0, 0);
            layout.Controls.Add(buttons, 0, 1);
            dialog.Controls.Add(layout);
            return dialog.ShowDialog();
        }
    }
}
