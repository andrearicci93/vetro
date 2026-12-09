using System;
using System.Collections.Generic;
using System.Linq;
using Launcher.Core;

namespace Launcher.Tests
{
    internal static class UsbSourcesTests
    {
        private const string MyContents = "com.samsung.tv.mycontents";

        // A Tizen 6 mount table as /proc/mounts shows it, with one drive (two partitions) and a second drive; the rest is the TV's own.
        private const string Mounts =
            "/dev/root / squashfs ro,relatime 0 0\n" +
            "tmpfs /opt/media tmpfs rw,nosuid,nodev,relatime,size=4096k 0 0\n" +
            "/dev/sdb1 /opt/media/USBDriveB1 vfat rw,nosuid,nodev,noexec,relatime 0 0\n" +
            "/dev/sda1 /opt/media/USBDriveA1 vfat rw,nosuid,nodev,noexec,relatime 0 0\n" +
            "/dev/sda2 /opt/media/USBDriveA2 exfat rw,nosuid,nodev,noexec,relatime 0 0\n" +
            "/dev/sda1 /opt/media/USBDriveA1 vfat rw,nosuid,nodev,noexec,relatime 0 0\n" +
            "/dev/mmcblk0p20 /opt/usr ext4 rw,relatime 0 0\n" +
            "/dev/sdc1 /opt/media/USBDrive vfat rw 0 0\n" +
            "/dev/sdc1 /opt/media/USBDriveA1x vfat rw 0 0\n" +
            "/dev/sdc1 /opt/media/USBDrivea1 vfat rw 0 0\n" +
            "/dev/sdc1 /opt/media/USBDriveA1/../x vfat rw 0 0\n";

        private sealed class Control : ISourceControl
        {
            public readonly List<string> Calls = new List<string>();
            public int FailAt;
            private int Step(string call) { Calls.Add(call); return Calls.Count == FailAt ? -13 : 0; }
            public int Create(out IntPtr handle) { handle = new IntPtr(1); return Step("create"); }
            public int SetAppId(IntPtr handle, string id) { return Step("app=" + id); }
            public int AddData(IntPtr handle, string key, string value) { return Step(key + "=" + value); }
            public int Send(IntPtr handle) { return Step("send"); }
            public void Destroy(IntPtr handle) { Calls.Add("destroy"); }
        }

        private static string Sources(bool usbLine)
        {
            return "# Sources in physical port order\n" +
                "in-tv\tTV\tsource:0\t\t\t\t\tsource:0\n" +
                "in-hdmi1\tHDMI 1\tsource:13\t\t\t\t\tsource:13\n" +
                (usbLine ? "in-usb\tUSB\tusb:" + MyContents + "\n" : "");
        }

        private static string Names(AppEntry[] list) { return string.Join("|", list.Select(e => e.Label + (e.UsbPath != null ? "@" + e.UsbPath : ""))); }

        public static void Run()
        {
            T.Run("usb: the mount table gives the TV's USB partitions, in drive order, once each", () =>
            {
                List<UsbDrive> drives = UsbSources.ParseMounts(Mounts);
                T.Eq(string.Join(",", drives.Select(d => d.MountPath + "=" + d.Device)),
                    "/opt/media/USBDriveA1=/dev/sda1,/opt/media/USBDriveA2=/dev/sda2,/opt/media/USBDriveB1=/dev/sdb1", "only /opt/media/USBDrive<letter><digits>");
                T.Eq(UsbSources.ParseMounts("").Count, 0, "an empty table has no drive");
                T.Eq(UsbSources.ParseMounts(null).Count, 0, "no table has no drive");
                string many = "";
                foreach (char c in "ABCDEFG") many += "/dev/sd" + char.ToLowerInvariant(c) + "1 /opt/media/USBDrive" + c + "1 vfat rw 0 0\n";
                T.Eq(UsbSources.ParseMounts(many).Count, UsbSources.MaxDrives, "at most four drive tiles");
                T.True(UsbSources.Mounted(Mounts, "/opt/media/USBDriveB1"), "a mounted drive is still there");
                T.True(!UsbSources.Mounted(Mounts, "/opt/media/USBDriveC1"), "a pulled-out drive is not");
                T.True(!UsbSources.Mounted(Mounts, "/opt/media"), "only a drive's own mount point counts");
            });

            T.Run("usb: names from the kernel's vendor and model, plain text only", () =>
            {
                T.Eq(UsbSources.BlockName("/dev/sda1"), "sda", "partition to disk");
                T.Eq(UsbSources.BlockName("/dev/sdab12"), "sdab", "two-letter disk");
                T.Eq(UsbSources.BlockName("/dev/sda"), "sda", "a whole-disk mount");
                T.Eq(UsbSources.BlockName("/dev/mmcblk0p1"), null, "not a USB disk");
                T.Eq(UsbSources.BlockName("/dev/sd../x"), null, "no path tricks");
                T.Eq(UsbSources.BlockName(null), null, "no device");
                T.Eq(UsbSources.CleanName("SanDisk \n", "Ultra Fit       \n"), "SanDisk Ultra Fit", "vendor and model, spaces folded");
                T.Eq(UsbSources.CleanName("<b>Evil</b>", "&amp;"), "b Evil b amp", "no markup reaches a label");
                T.Eq(UsbSources.CleanName("", "  "), null, "nothing left");
                T.Eq(UsbSources.CleanName(new string('x', 50), null).Length, 32, "a long name is cut");
            });

            T.Run("usb: the list's USB line becomes one tile per drive, where the line was", () =>
            {
                CatalogResult parsed = Catalog.Parse(Sources(true));
                T.Eq(parsed.Problems.Length, 0, "the USB line parses");
                T.Eq(parsed.Entries.Length, 3, "two inputs and the USB line");
                AppEntry line = parsed.Entries[2];
                T.True(line.UsbTemplate && line.AppId == MyContents && line.RowKey == null && line.SourceType == -1 && !line.IsSystem, "the USB line opens My Contents and never goes in the row");

                var names = new Dictionary<string, string> { { "/dev/sda1", "SanDisk Ultra" }, { "/dev/sda2", "SanDisk Ultra" }, { "/dev/sdb1", null } };
                AppEntry[] shown = UsbSources.Expand(parsed.Entries, UsbSources.ParseMounts(Mounts), d => names[d], Catalog.BuiltInInputs);
                T.Eq(Names(shown), "TV|HDMI 1|SanDisk Ultra@/opt/media/USBDriveA1|SanDisk Ultra 2@/opt/media/USBDriveA2|USB@/opt/media/USBDriveB1",
                    "one tile per partition, named, numbered when the name repeats");
                T.True(shown.Skip(2).All(e => e.Slug == "in-usb" && e.AppId == MyContents && e.RowKey == null && !e.UsbTemplate && e.SourceType == -1), "drive tiles share the USB picture");
                T.True(!RowEdit.CanAddFrom(shown.Skip(2).ToArray(), new AppEntry[0]), "a drive tile cannot be put in the row");

                AppEntry[] none = UsbSources.Expand(parsed.Entries, new List<UsbDrive>(), d => null, Catalog.BuiltInInputs);
                T.Eq(Names(none), "TV|HDMI 1", "no drive: Sources as before");
                T.True(ListWatch.Same(none, Catalog.Parse(Sources(false)).Entries), "the same page as a list without the USB line");

                AppEntry[] old = Catalog.Parse(Sources(false)).Entries;
                T.True(UsbSources.Expand(old, UsbSources.ParseMounts(Mounts), d => "x", Catalog.BuiltInInputs) == old, "a list without the USB line is left alone");

                T.True(UsbSources.Expand(parsed.Entries, UsbSources.ParseMounts(Mounts), d => { throw new InvalidOperationException(); }, Catalog.BuiltInInputs)
                    .Skip(2).All(e => e.Label.StartsWith("USB", StringComparison.Ordinal)), "a name that cannot be read is USB");
            });

            T.Run("usb: a list that is only the USB line still shows the TV's inputs", () =>
            {
                AppEntry[] only = Catalog.Parse("in-usb\tUSB\tusb:" + MyContents + "\n").Entries;
                T.Eq(Names(UsbSources.Expand(only, new List<UsbDrive>(), null, Catalog.BuiltInInputs)), "TV|HDMI 1|HDMI 2|HDMI 3|HDMI 4", "no drive: the built-in inputs");
                T.Eq(Names(UsbSources.Expand(only, UsbSources.ParseMounts("/dev/sda1 /opt/media/USBDriveA1 vfat rw 0 0"), null, Catalog.BuiltInInputs)),
                    "TV|HDMI 1|HDMI 2|HDMI 3|HDMI 4|USB@/opt/media/USBDriveA1", "a drive: after them");
            });

            T.Run("usb: a bad USB line is refused", () =>
            {
                foreach (string bad in new[] { "usb:", "usb:my contents", "usb:a;reboot", "usb:" + MyContents + "\tcom.x.y", })
                {
                    string[] f = bad.Split('\t');
                    string line = "in-usb\tUSB\t" + f[0] + (f.Length > 1 ? "\t" + f[1] : "");
                    T.Eq(Catalog.Parse(line).Entries.Length, 0, "refused: " + bad);
                }
                T.Eq(Catalog.Parse("in-usb\tUSB\tusb:" + MyContents + "\t\t\t\tshard\tapp:" + MyContents).Entries[0].ViaShard, false, "no plugin takes the USB line");
                T.Eq(Catalog.Parse("in-usb\tUSB\tusb:" + MyContents + "\t\t\t\t\tapp:" + MyContents).Entries[0].RowKey, null, "no row key on the USB line");
                T.Eq(Catalog.Parse("in-usb\tUSB\tusb:" + MyContents + "\t\t\t\t\t\thttps://x.se").Entries.Length, 0, "no HbbTV link on the USB line");
            });

            T.Run("usb: a drive tile opens My Contents on that drive, as Samsung's Source tile does", () =>
            {
                AppEntry tile = UsbSources.Expand(Catalog.Parse(Sources(true)).Entries, UsbSources.ParseMounts(Mounts), d => "SanDisk Ultra", null)[2];
                var api = new Control();
                T.Eq(UsbSources.Send(tile, p => UsbSources.Mounted(Mounts, p), api), 0, "request sent");
                T.Eq(string.Join("|", api.Calls), "create|app=" + MyContents + "|device_name=SanDisk Ultra|device_path=/opt/media/USBDriveA1|device_type=USB|send|destroy",
                    "name, mount point and type, then cleanup");

                api = new Control();
                T.Eq(UsbSources.Send(tile, p => false, api), -2, "a drive pulled out is not sent");
                T.Eq(api.Calls.Count, 0, "no request made for it");

                for (int fail = 1; fail <= 6; fail++)
                {
                    api = new Control { FailAt = fail };
                    T.Eq(UsbSources.Send(tile, p => true, api), -13, "native failure propagates at step " + fail);
                    T.Eq(api.Calls.Contains("destroy"), fail != 1, "only a created handle is destroyed at step " + fail);
                    if (fail < 6) T.True(!api.Calls.Contains("send"), "an incomplete request is never sent at step " + fail);
                }

                var notUsb = new AppEntry("in-usb", "USB", MyContents, null, null, -1, null, false, null, null, false, null, null, null, "/opt/media/../etc");
                api = new Control();
                T.Eq(UsbSources.Send(notUsb, p => true, api), -22, "only a USB mount point is sent");
                T.Eq(UsbSources.Send(Catalog.Parse(Sources(true)).Entries[0], p => true, api), -22, "an input is not a drive");
                T.Eq(api.Calls.Count, 0, "nothing sent for them");
            });
        }
    }
}
