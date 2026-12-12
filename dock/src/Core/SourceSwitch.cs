using System;
using System.Globalization;
using System.IO;

namespace Launcher.Core
{
    // The launcher and the service's one-shot command share this request. The
    // interface also lets desktop tests check every native call and its cleanup.
    internal interface ISourceControl
    {
        int Create(out IntPtr handle);
        int SetAppId(IntPtr handle, string appId);
        int AddData(IntPtr handle, string key, string value);
        int Send(IntPtr handle);
        void Destroy(IntPtr handle);
    }

    /// <summary>Chooses the resource tv-viewer needs without confusing it with optional dock artwork.</summary>
    internal static class SourceSwitch
    {
        private const string LegacyIconDir = "/usr/apps/com.samsung.tv.theme-resource/shared/res/org.tizen.menu/Settings_Popup/device_icon/";

        public static string ResolveIcon(AppEntry entry, Func<string, bool> exists)
        {
            if (entry == null || entry.SourceType < 0 || exists == null) return null;
            if (Catalog.ValidSourceIconPath(entry.SourceIcon) && exists(entry.SourceIcon)) return entry.SourceIcon;

            string name = entry.SourceType == 0 ? "tv"
                : entry.SourceType >= 13 && entry.SourceType <= 16 ? "hdmi" + (entry.SourceType - 12)
                : entry.SourceType == 33 ? "dpport" : null;
            if (name == null) return null;
            // Samsung's folder holds PNG files up to the 2024 firmware and WebP files from the 2025 Tizen 9 firmware (checked on the stock
            // 2025 package), so either is a real resource for tv-viewer.
            foreach (string extension in FallbackExtensions)
            {
                string fallback = LegacyIconDir + "r_icon_device_s_" + name + extension;
                if (exists(fallback)) return fallback;
            }
            return null;
        }

        private static readonly string[] FallbackExtensions = { ".png", ".webp" };

        /// <summary>The remote key the dashboard's Inputs page falls back to when no icon exists on this firmware (TV and HDMI 1-4 only).
        /// A key name is letters and digits only, so it is safe on a command line.</summary>
        public static string FallbackKey(AppEntry entry)
        {
            if (entry == null) return null;
            if (entry.SourceType == 0) return "XF86DiscretSourceTV";
            if (entry.SourceType >= 13 && entry.SourceType <= 16) return "XF86DiscretHDMI" + (entry.SourceType - 12).ToString(CultureInfo.InvariantCulture);
            return null;
        }

        /// <summary>Samsung's own name for the TV source in Tizen's SourceType and the firmware's source_type value.</summary>
        public const int TvSourceType = 0;

        /// <summary>
        /// The service id to tune to along with a TV-source request, or null for the request Vetro has always sent.
        ///
        /// Samsung's live TV app answers "switch to source 0" with nothing while it is already on that source: its own log says
        /// "Invalid source type or same source", and the request is accepted (rc 0) with nothing happening on screen. That is what
        /// happens on a Samsung TV Plus channel, which plays inside the TV source: the Live TV tile looked dead (checked on a
        /// UN43CU8000FXZA, Tizen 9.0). Asking the same app for the source *and* a channel (change_source_with_svcid) makes it tune,
        /// which leaves TV Plus for the antenna.
        ///
        /// Only then: with the TV already on the TV source (<paramref name="currentSourceType"/> 0, the firmware's
        /// memory/system/source_type), for a TV-source entry that carries an id. Coming from an app or an HDMI input the plain request
        /// already works and Samsung's app resumes the channel the viewer left, so nothing is added and nothing changes.
        /// </summary>
        public static string TuneTo(AppEntry entry, int currentSourceType)
        {
            if (entry == null || entry.SourceType != TvSourceType || currentSourceType != TvSourceType) return null;
            return Catalog.ServiceId(entry.SourceSvcId);
        }

        public static int Send(int type, string label, string icon, Func<string, bool> exists, ISourceControl control, string svcId = null)
        {
            if (type < 0 || type > 65535 || string.IsNullOrWhiteSpace(label) || label.Length > 80 ||
                !Catalog.ValidSourceIconPath(icon) || exists == null || control == null) return -22;
            foreach (char c in label) if (char.IsControl(c)) return -22;
            if (!exists(icon)) return -2;

            IntPtr handle;
            int rc = control.Create(out handle);
            if (rc != 0) return rc;
            if (handle == IntPtr.Zero) return -22;
            try
            {
                rc = control.SetAppId(handle, "org.tizen.tv-viewer");
                if (rc != 0) return rc;
                string n = type.ToString(CultureInfo.InvariantCulture);
                // The two last pairs are optional and only ever added for the TV source with a usable channel id (TuneTo): every other
                // request, and every TV with no channel id in its list, sends exactly what it sent before. change_source_with_svcid holds
                // the id itself, as Samsung's own Source menu sends it (CoBA CompSourceTV.ChangeSource on Tizen 6.0, 9 and 10) and as
                // tv-viewer's m_ProcessChangeSource reads it; svcid carries the same id for tv-viewer's own svcid handler, which is the
                // pair first tried on a UN43CU8000FXZA (Tizen 9.0). Firmware that knows neither ignores them.
                string tune = type == TvSourceType ? Catalog.ServiceId(svcId) : null;
                string[] data = tune == null
                    ? new[] { "change_source", n, "sourceType", n, "sourceName", label, "sourceIcon", icon,
                        "mbrIndex", "-2", "__K_EX_LAUNCH_REQUESTOR", "user" }
                    : new[] { "change_source", n, "sourceType", n, "sourceName", label, "sourceIcon", icon,
                        "mbrIndex", "-2", "__K_EX_LAUNCH_REQUESTOR", "user", "change_source_with_svcid", tune, "svcid", tune };
                for (int i = 0; i < data.Length; i += 2)
                {
                    rc = control.AddData(handle, data[i], data[i + 1]);
                    if (rc != 0) return rc;
                }
                return control.Send(handle);
            }
            finally { control.Destroy(handle); }
        }

        // A bounded command, not a general app launcher: exactly one numeric
        // source, one label and an existing firmware icon; no UI or persistent state.
        public static int RunCommand(string[] args, Func<string, bool> exists, ISourceControl control, TextWriter output)
        {
            int type;
            if (args == null || args.Length != 4 || args[0] != "--switch-source" ||
                !int.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out type))
            {
                output.WriteLine("Invalid source-switch arguments");
                return 2;
            }
            int rc = Send(type, args[2], args[3], exists, control);
            output.WriteLine("source_type=" + type.ToString(CultureInfo.InvariantCulture) + " rc=" + rc);
            return rc == 0 ? 0 : 1;
        }
    }
}
