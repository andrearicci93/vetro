using System;
using System.Collections.Generic;
using System.Text;

namespace Launcher.Core
{
    /// <summary>A USB drive the TV has mounted: its mount point and the block device behind it, as the mount table gives them.</summary>
    internal sealed class UsbDrive
    {
        public readonly string MountPath;
        public readonly string Device;
        public UsbDrive(string mountPath, string device) { MountPath = mountPath; Device = device; }
    }

    /// <summary>
    /// USB drives on the Sources page. Samsung's Source list shows a plugged-in drive as a source (SourceType USB, 53) and opens it in
    /// My Contents with the drive's name, mount point and the type "USB" (CompSource SourceChangeViaAppControl, the same on Tizen 6.0, 6.5,
    /// 9 and 10). Samsung's source cache keeps a drive after it is pulled out, so the drives come from the mount table instead: the storage
    /// service mounts every drive at /opt/media/USBDrive, a letter and the partition number (USBDriveA1), on every generation in the dumps.
    /// Vetro writes one <c>usb:appId</c> line in the Sources list only when My Contents is installed; the dock puts one tile per mounted
    /// drive in its place, and a TV with no drive, or no My Contents, shows Sources as before.
    /// </summary>
    internal static class UsbSources
    {
        /// <summary>At most this many drive tiles (a TV has two or three USB ports; a hub could add more).</summary>
        public const int MaxDrives = 4;

        public const string MountRoot = "/opt/media/USBDrive";

        /// <summary>The label of a drive whose name cannot be read.</summary>
        public const string DefaultLabel = "USB";

        private const int MaxNameLength = 32;

        /// <summary>A mount point as the TV names a USB partition: /opt/media/USBDrive, one capital letter, one to three digits.</summary>
        public static bool IsMountPath(string s)
        {
            if (s == null || !s.StartsWith(MountRoot, StringComparison.Ordinal)) return false;
            string rest = s.Substring(MountRoot.Length);
            if (rest.Length < 2 || rest.Length > 4 || rest[0] < 'A' || rest[0] > 'Z') return false;
            for (int i = 1; i < rest.Length; i++) if (rest[i] < '0' || rest[i] > '9') return false;
            return true;
        }

        /// <summary>
        /// The USB drives in a mount table (/proc/mounts: device, mount point, type, options), by mount point (USBDriveA1 before
        /// USBDriveB1), each once, at most <see cref="MaxDrives"/>. Lines of anything else are skipped.
        /// </summary>
        public static List<UsbDrive> ParseMounts(string text)
        {
            var byPath = new SortedDictionary<string, UsbDrive>(StringComparer.Ordinal);
            foreach (string raw in (text ?? "").Split('\n'))
            {
                string[] f = raw.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (f.Length < 2 || !IsMountPath(f[1]) || byPath.ContainsKey(f[1])) continue;
                byPath[f[1]] = new UsbDrive(f[1], f[0]);
            }
            var drives = new List<UsbDrive>();
            foreach (UsbDrive d in byPath.Values) { if (drives.Count >= MaxDrives) break; drives.Add(d); }
            return drives;
        }

        /// <summary>True when the mount table still holds this drive: checked again just before it is opened.</summary>
        public static bool Mounted(string mounts, string mountPath)
        {
            if (!IsMountPath(mountPath)) return false;
            foreach (string raw in (mounts ?? "").Split('\n'))
            {
                string[] f = raw.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                if (f.Length >= 2 && f[1] == mountPath) return true;
            }
            return false;
        }

        /// <summary>The disk behind a partition device (/dev/sda1 is sda), where the kernel keeps its vendor and model; null for anything else.</summary>
        public static string BlockName(string device)
        {
            if (device == null || !device.StartsWith("/dev/sd", StringComparison.Ordinal)) return null;
            int end = 7;
            while (end < device.Length && device[end] >= 'a' && device[end] <= 'z') end++;
            if (end == 7 || end - 5 > 6) return null;
            for (int i = end; i < device.Length; i++) if (device[i] < '0' || device[i] > '9') return null;
            return device.Substring(5, end - 5);
        }

        /// <summary>
        /// The drive's vendor and model as one plain name ("SanDisk Ultra Fit"): letters, digits, spaces and . - _ only (the dock draws
        /// labels as text markup), spaces folded, at most 32 characters; null when nothing is left.
        /// </summary>
        public static string CleanName(string vendor, string model)
        {
            var sb = new StringBuilder();
            foreach (char c in ((vendor ?? "") + " " + (model ?? "")))
            {
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_';
                if (ok) sb.Append(c);
                else if (sb.Length > 0 && sb[sb.Length - 1] != ' ') sb.Append(' ');
            }
            string name = sb.ToString().Trim();
            if (name.Length > MaxNameLength) name = name.Substring(0, MaxNameLength).TrimEnd();
            return name.Length > 0 ? name : null;
        }

        /// <summary>
        /// The Sources list with the USB line replaced by one tile per drive (labelled with <paramref name="nameOf"/>'s name for the drive's
        /// device, "USB" when it has none; the same name twice gets a number). A list without the USB line comes back as it is. When the USB
        /// line is all the list holds, the built-in inputs come first, as for an empty list.
        /// </summary>
        public static AppEntry[] Expand(AppEntry[] listed, IList<UsbDrive> drives, Func<string, string> nameOf, Func<AppEntry[]> builtIn)
        {
            if (listed == null) return null;
            int at = -1;
            for (int i = 0; i < listed.Length; i++) if (listed[i].UsbTemplate) { at = i; break; }
            if (at < 0) return listed;
            AppEntry template = listed[at];
            var others = new List<AppEntry>();
            int insertAt = 0;
            for (int i = 0; i < listed.Length; i++)
            {
                if (listed[i].UsbTemplate) continue;
                if (i < at) insertAt++;
                others.Add(listed[i]);
            }
            if (others.Count == 0 && builtIn != null) { others.AddRange(builtIn()); insertAt = others.Count; }

            var tiles = new List<AppEntry>();
            var used = new Dictionary<string, int>(StringComparer.Ordinal);
            int count = 0;
            foreach (UsbDrive d in drives ?? new UsbDrive[0])
            {
                if (count >= MaxDrives || d == null || !IsMountPath(d.MountPath)) continue;
                string name = null;
                try { name = nameOf == null ? null : CleanName(nameOf(d.Device), null); }
                catch (Exception) { name = null; }
                string label = name ?? DefaultLabel;
                int seen;
                used.TryGetValue(label, out seen);
                used[label] = seen + 1;
                if (seen > 0) label = label + " " + (seen + 1).ToString(System.Globalization.CultureInfo.InvariantCulture);
                tiles.Add(new AppEntry(template.Slug, label, template.AppId, null, null, -1, null, false, null, null, false, null, null, null, d.MountPath));
                count++;
            }
            others.InsertRange(insertAt, tiles);
            return others.ToArray();
        }

        /// <summary>
        /// Opens a drive tile the way Samsung's Source tile does: a launch request to the app (My Contents) with the drive's name, its mount
        /// point and the type "USB". My Contents only shows itself for a request with at least three of these values (fewer and it starts in
        /// the background), and with them it opens on that drive. <paramref name="mounted"/> is asked first: a drive pulled out since the page
        /// was made is not sent (-2). Every value is checked here, and the request carries them as data, never through a shell.
        /// </summary>
        public static int Send(AppEntry entry, Func<string, bool> mounted, ISourceControl control)
        {
            if (entry == null || !IsMountPath(entry.UsbPath) || !Catalog.ValidAppId(entry.AppId) || string.IsNullOrWhiteSpace(entry.Label)
                || entry.Label.Length > 40 || mounted == null || control == null) return -22;
            foreach (char c in entry.Label) if (char.IsControl(c)) return -22;
            if (!mounted(entry.UsbPath)) return -2;

            IntPtr handle;
            int rc = control.Create(out handle);
            if (rc != 0) return rc;
            if (handle == IntPtr.Zero) return -22;
            try
            {
                rc = control.SetAppId(handle, entry.AppId);
                if (rc != 0) return rc;
                string[] data = { "device_name", entry.Label, "device_path", entry.UsbPath, "device_type", "USB" };
                for (int i = 0; i < data.Length; i += 2)
                {
                    rc = control.AddData(handle, data[i], data[i + 1]);
                    if (rc != 0) return rc;
                }
                return control.Send(handle);
            }
            finally { control.Destroy(handle); }
        }
    }
}
