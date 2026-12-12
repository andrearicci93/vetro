using System;
using System.Collections.Generic;
using System.IO;
using Launcher.Core;

namespace Launcher.Tests
{
    internal static class SourceSwitchTests
    {
        private const string ResourceRoot = "/usr/apps/com.samsung.tv.theme-resource/shared/res/";
        private const string HdmiIcon = ResourceRoot + "VD_ICONS/i_icon_device_m_microhdmi.svg";
        private const string PcIcon = ResourceRoot + "VD_ICONS/i_icon_device_m_pc.svg";
        private const string HdmiFallback = ResourceRoot + "org.tizen.menu/Settings_Popup/device_icon/r_icon_device_s_hdmi1.png";
        private const string HdmiFallbackWebp = ResourceRoot + "org.tizen.menu/Settings_Popup/device_icon/r_icon_device_s_hdmi1.webp";
        private const string TvIcon = ResourceRoot + "org.tizen.menu/Settings_Popup/device_icon/r_icon_device_s_tv.png";
        // A real service id of the TV's own channel database (SRV.srvId): signed 64-bit, negative on the test TV.
        private const string SvcId = "-8646911284551352320";

        private static string Line(string source, string icon, string artwork = "")
        {
            return string.Join("\t", new[] { "in-usbc", "USB-C", source, "", artwork, "", "", source, "", icon });
        }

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

        public static void Run()
        {
            T.Run("source request: launcher and service send the complete native request", () =>
            {
                var api = new Control();
                T.Eq(SourceSwitch.Send(41, "USB-C", PcIcon, p => p == PcIcon, api), 0, "native request accepted");
                T.Eq(string.Join("|", api.Calls), "create|app=org.tizen.tv-viewer|change_source=41|sourceType=41|sourceName=USB-C|sourceIcon=" + PcIcon + "|mbrIndex=-2|__K_EX_LAUNCH_REQUESTOR=user|send|destroy", "all extra data and cleanup are sent in order");
                for (int fail = 1; fail <= 9; fail++)
                {
                    api = new Control { FailAt = fail };
                    T.Eq(SourceSwitch.Send(13, "HDMI", HdmiIcon, p => true, api), -13, "native failure propagates at step " + fail);
                    T.Eq(api.Calls.Contains("destroy"), fail != 1, "only a created handle is destroyed at step " + fail);
                    if (fail < 9) T.True(!api.Calls.Contains("send"), "incomplete request is never launched at step " + fail);
                }
            });

            T.Run("source command: bounded arguments, no GUI state and nonzero failure status", () =>
            {
                var api = new Control();
                var output = new StringWriter();
                T.Eq(SourceSwitch.RunCommand(new[] { "--switch-source", "33", "DisplayPort", PcIcon }, p => true, api, output), 0, "one-shot service request succeeds");
                T.True(output.ToString().Contains("source_type=33 rc=0"), "result identifies the request without private metadata");
                foreach (string value in new[] { "-1", "65536", "41;id", "+41", " 41", "invalid" })
                {
                    api = new Control();
                    T.True(SourceSwitch.RunCommand(new[] { "--switch-source", value, "USB-C", PcIcon }, p => true, api, output) != 0, "invalid ID refused: " + value);
                    T.Eq(api.Calls.Count, 0, "invalid command never creates a request");
                }
                foreach (string label in new[] { "", "bad\nname", new string('x', 81) })
                {
                    api = new Control();
                    T.True(SourceSwitch.Send(41, label, PcIcon, p => true, api) != 0, "invalid label refused");
                    T.Eq(api.Calls.Count, 0, "invalid label cannot launch");
                }
                api = new Control();
                T.True(SourceSwitch.Send(41, "USB-C", "/tmp/private.svg", p => true, api) != 0, "non-firmware icon refused");
                T.True(SourceSwitch.Send(41, "USB-C", PcIcon, p => false, api) != 0, "missing icon refused");
                T.Eq(api.Calls.Count, 0, "invalid or missing icons never reach the API");
                api = new Control { FailAt = 9 };
                T.Eq(SourceSwitch.RunCommand(new[] { "--switch-source", "41", "USB-C", PcIcon }, p => true, api, output), 1, "a rejected native launch cannot look successful to the service");
            });

            T.Run("live TV: the TV source names the channel to tune only when the TV is already on it", () =>
            {
                // Vetro's list gives the TV source the antenna channel to land on (eleventh column).
                var live = Catalog.Parse(string.Join("\t", new[] { "livetv", "Live TV", "source:0", "", "", "", "", "live:RF", "", "", SvcId }));
                T.Eq(live.Problems.Length, 0, "the channel column is accepted");
                T.Eq(live.Entries.Length, 1, "one Live TV tile");
                var tv = live.Entries[0];
                T.Eq(tv.SourceType, 0, "Live TV switches to the TV source");
                T.Eq(tv.SourceSvcId, SvcId, "a signed 64-bit service id survives the list unchanged");
                T.Eq(Catalog.Parse(string.Join("\t", new[] { "livetv", "Live TV", "source:0", "", "", "", "", "live:RF", "", "", "9223372036854775807" })).Entries[0].SourceSvcId, "9223372036854775807", "the largest id the column can hold is kept");

                // Only the one case Samsung's app ignores: the TV is already on the TV source (a TV Plus channel plays inside it).
                T.Eq(SourceSwitch.TuneTo(tv, 0), SvcId, "already on the TV source: the request names the channel as well");
                T.Eq(SourceSwitch.TuneTo(tv, -1), null, "from an app the plain request already switches, so nothing is added");
                T.Eq(SourceSwitch.TuneTo(tv, 13), null, "from HDMI 1 either");
                T.Eq(SourceSwitch.TuneTo(null, 0), null, "no entry, no channel");
                var hdmi = Catalog.Parse(Line("source:13", HdmiIcon)).Entries[0];
                T.Eq(SourceSwitch.TuneTo(hdmi, 0), null, "an HDMI input has no channel to tune");
                T.Eq(SourceSwitch.TuneTo(Catalog.Parse("livetv\tLive TV\tsource:0").Entries[0], 0), null, "a list without the column switches source exactly as before");

                // The native request: the two extra pairs are added, everything else is what it has always been.
                var api = new Control();
                T.Eq(SourceSwitch.Send(0, "TV", TvIcon, p => p == TvIcon, api, SvcId), 0, "the request with a channel is accepted");
                T.Eq(string.Join("|", api.Calls), "create|app=org.tizen.tv-viewer|change_source=0|sourceType=0|sourceName=TV|sourceIcon=" + TvIcon +
                    "|mbrIndex=-2|__K_EX_LAUNCH_REQUESTOR=user|change_source_with_svcid=" + SvcId + "|svcid=" + SvcId + "|send|destroy", "tv-viewer is asked for the source and the channel");
                var plain = new Control();
                T.Eq(SourceSwitch.Send(0, "TV", TvIcon, p => p == TvIcon, plain, null), 0, "without a channel the request still goes");
                T.Eq(string.Join("|", plain.Calls), "create|app=org.tizen.tv-viewer|change_source=0|sourceType=0|sourceName=TV|sourceIcon=" + TvIcon +
                    "|mbrIndex=-2|__K_EX_LAUNCH_REQUESTOR=user|send|destroy", "no channel: byte for byte the request Vetro always sent");
                var legacy = new Control();
                SourceSwitch.Send(0, "TV", TvIcon, p => p == TvIcon, legacy);
                T.Eq(string.Join("|", legacy.Calls), string.Join("|", plain.Calls), "a caller that knows nothing of channels is unaffected");

                // Anything that is not a plain signed number, and any other source, sends the request unchanged.
                foreach (string bad in new[] { "", " 12", "12 ", "12x", "0x10", "+12", "1,2", "9223372036854775808", "99999999999999999999", "1;id", "-", "1 2" })
                {
                    var one = new Control();
                    T.Eq(SourceSwitch.Send(0, "TV", TvIcon, p => true, one, bad), 0, "an unusable service id does not stop the switch: " + bad);
                    T.True(!string.Join("|", one.Calls).Contains("svcid"), "an unusable service id never reaches tv-viewer: " + bad);
                    T.Eq(Catalog.ServiceId(bad), null, "an unusable service id has no value: " + bad);
                }
                // In the list such a value is reported and dropped; the tile stays, because a dead Live TV tile is worse than a plain switch.
                foreach (string bad in new[] { "12x", "0x10", "+12", "1,2", "9223372036854775808", "1;id", "-" })
                {
                    var one = Catalog.Parse(string.Join("\t", new[] { "livetv", "Live TV", "source:0", "", "", "", "", "live:RF", "", "", bad }));
                    T.Eq(one.Entries.Length, 1, "the tile survives an unusable id: " + bad);
                    T.Eq(one.Entries[0].SourceSvcId, null, "and switches without one: " + bad);
                    T.Eq(one.Problems.Length, 1, "which is reported: " + bad);
                }
                var other = new Control();
                SourceSwitch.Send(13, "HDMI 1", HdmiIcon, p => true, other, SvcId);
                T.True(!string.Join("|", other.Calls).Contains("svcid"), "only the TV source carries a channel");
                var wrongSource = Catalog.Parse(string.Join("\t", new[] { "in-hdmi1", "HDMI 1", "source:13", "", "", "", "", "source:13", "", "", SvcId }));
                T.Eq(wrongSource.Entries.Length, 0, "a channel on an input that has none is refused");
                T.Eq(wrongSource.Problems.Length, 1, "and reported");
                T.Eq(Catalog.Parse(string.Join("\t", new[] { "netflix", "Netflix", "org.tizen.netflix-app", "", "", "", "", "app:org.tizen.netflix-app", "", "", SvcId })).Entries.Length, 0, "an ordinary app cannot carry one either");
            });

            T.Run("built-in list: Live TV switches to the TV source, as the Sources page does", () =>
            {
                var built = new Dictionary<string, AppEntry>();
                foreach (AppEntry e in Catalog.BuiltIn()) built[e.Slug] = e;
                T.True(built.ContainsKey("livetv"), "the built-in list still has Live TV");
                T.Eq(built["livetv"].SourceType, 0, "with no list from Vetro, Live TV still switches to the TV source");
                T.Eq(built["livetv"].SourceSvcId, null, "the built-in list knows no channel: the request is the plain one");
                T.Eq(SourceSwitch.FallbackKey(built["livetv"]), "XF86DiscretSourceTV", "and falls back to the TV key where the firmware has no icon");
                AppEntry inputTv = null;
                foreach (AppEntry e in Catalog.BuiltInInputs()) if (e.Slug == "in-tv") inputTv = e;
                T.Eq(built["livetv"].SourceType, inputTv.SourceType, "Live TV and the Sources page's TV entry ask for the same thing");
                // The TV Plus tile has no app id of its own to fall back to: Vetro's own list names the standalone app (dock-catalog.js).
                T.Eq(built["tvplus"].AppId, "org.tizen.tv-viewer", "the built-in TV Plus tile stays Samsung's live TV app; no app id is ever hard-coded");
            });

            T.Run("monitor sources: USB-C retains its source icon independently of artwork", () =>
            {
                var result = Catalog.Parse(Line("source:41", PcIcon));
                T.Eq(result.Problems.Length, 0, "the G8's USB-C source is accepted");
                T.Eq(result.Entries.Length, 1, "one physical input");
                var usb = result.Entries[0];
                T.Eq(usb.SourceType, 41, "the native source ID stays unchanged");
                T.Eq(usb.RowKey, "source:41", "USB-C can be kept in the row");
                T.Eq(usb.SourceIcon, PcIcon, "the SVG path reaches source switching");
                T.Eq(usb.IconPath, null, "Samsung artwork may remain disabled");
                T.True(!Catalog.ValidIconPath(PcIcon), "source SVG support does not change the PNG-only artwork renderer");
                var artwork = ResourceRoot + "icon.png";
                var separate = Catalog.Parse(Line("source:41", PcIcon, artwork)).Entries[0];
                T.Eq(separate.IconPath, artwork, "optional tile artwork has its own value");
                T.Eq(separate.SourceIcon, PcIcon, "the input resource does not follow tile artwork");
                T.True(!ListWatch.Same(result.Entries, Catalog.Parse(Line("source:41", HdmiIcon)).Entries), "a changed source icon reloads the list");
                T.True(ListWatch.Same(result.Entries, Catalog.Parse(Line("source:41", PcIcon)).Entries), "an unchanged resource does not reload");
            });

            T.Run("monitor sources: source resource paths are bounded and apply only to inputs", () =>
            {
                T.True(Catalog.ValidSourceIconPath(HdmiIcon), "Samsung's micro-HDMI SVG is accepted");
                T.True(Catalog.ValidSourceIconPath("/opt/usr/apps/com.samsung.tv.theme-resource/shared/res/a.png"), "the installed-package PNG location is accepted");
                T.True(Catalog.ValidSourceIconPath(HdmiFallbackWebp), "the 2025 firmware's WebP input icon is accepted");
                foreach (string path in new[] { "/etc/shadow.svg", "https://example.com/a.svg", "/usr/apps/a/../b.svg", "/usr/apps//a.svg", "/usr/apps/a b.svg", "/usr/apps/a.svg;id", "/usr/apps/a.jpg", "/usr/apps/" + new string('a', 230) + ".svg" })
                {
                    T.True(!Catalog.ValidSourceIconPath(path), "invalid source resource rejected: " + path);
                    T.Eq(Catalog.Parse(Line("source:41", path)).Entries.Length, 0, "invalid resource does not reach native switching");
                }
                T.Eq(Catalog.Parse(Line("org.tizen.browser", PcIcon)).Entries.Length, 0, "an ordinary app cannot carry a source resource");
                T.Eq(Catalog.Parse(Line("key:XF86Menu", PcIcon)).Entries.Length, 0, "a key shortcut cannot carry a source resource");
                var old = Catalog.Parse("in-hdmi1\tHDMI 1\tsource:13");
                T.Eq(old.Entries.Length, 1, "older three-column input lists still parse");
                T.Eq(old.Entries[0].SourceIcon, null, "older lists have no source resource");
            });

            T.Run("monitor sources: use an existing native resource or report it unavailable", () =>
            {
                var hdmi = Catalog.Parse(Line("source:13", HdmiIcon)).Entries[0];
                var usb = Catalog.Parse(Line("source:41", PcIcon)).Entries[0];
                T.Eq(SourceSwitch.ResolveIcon(hdmi, p => p == HdmiIcon || p == HdmiFallback), HdmiIcon, "the monitor's SVG wins over a TV fallback");
                T.Eq(SourceSwitch.ResolveIcon(hdmi, p => p == HdmiFallback), HdmiFallback, "an existing legacy HDMI icon remains usable");
                T.Eq(SourceSwitch.ResolveIcon(hdmi, p => p == HdmiFallbackWebp), HdmiFallbackWebp, "the 2025 firmware keeps the same icon as WebP, which is a real resource too");
                T.Eq(SourceSwitch.ResolveIcon(hdmi, p => p == HdmiFallback || p == HdmiFallbackWebp), HdmiFallback, "PNG is looked for first");
                T.Eq(SourceSwitch.ResolveIcon(hdmi, p => false), null, "a missing resource prevents the request");
                T.Eq(SourceSwitch.FallbackKey(hdmi), "XF86DiscretHDMI1", "with no icon at all HDMI 1 falls back to its key");
                T.Eq(SourceSwitch.FallbackKey(Catalog.Parse(Line("source:0", null)).Entries[0]), "XF86DiscretSourceTV", "and TV to the TV key");
                T.Eq(SourceSwitch.FallbackKey(usb), null, "an input without a key has no fallback");
                T.Eq(SourceSwitch.FallbackKey(null), null, "a missing entry has none");
                T.Eq(SourceSwitch.ResolveIcon(usb, p => p == PcIcon), PcIcon, "USB-C uses its discovered resource");
                T.Eq(SourceSwitch.ResolveIcon(usb, p => p.EndsWith("r_icon_device_s_tv.png", StringComparison.Ordinal)), null, "USB-C never guesses a TV icon");
                T.Eq(SourceSwitch.ResolveIcon(new AppEntry("a", "A", "org.a", null), p => true), null, "an ordinary app is not a source");
                T.Eq(SourceSwitch.ResolveIcon(null, p => true), null, "a missing entry cannot switch input");
            });
        }
    }
}
