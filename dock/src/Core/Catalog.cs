using System;
using System.Collections.Generic;
using System.Globalization;

namespace Launcher.Core
{
    /// <summary>One entry of the dock. <see cref="Slug"/> names the icon file (res/icons/slug.png).</summary>
    internal sealed class AppEntry
    {
        public readonly string Slug;
        public readonly string Label;
        public readonly string AppId;
        /// <summary>Tried when launching <see cref="AppId"/> fails. May be null.</summary>
        public readonly string FallbackAppId;
        /// <summary>
        /// X key name (for example XF86Menu) injected through the platform's key tool, as if the
        /// remote had sent it: opens Samsung's own Settings, Source and so on without knowing the
        /// app behind them. When set, <see cref="AppId"/> is only the fallback and may be null.
        /// </summary>
        public readonly string Key;
        /// <summary>
        /// Samsung's input number (TV 0, HDMI 1-4 are 13-16, as in Tizen's SourceType and the
        /// firmware's source_type value) to switch to, or -1. Switching asks tv-viewer, exactly as
        /// Samsung's own Source tile does.
        /// </summary>
        public readonly int SourceType;
        /// <summary>Name of a dock page to open (for example "inputs") instead of launching anything; null otherwise.</summary>
        public readonly string Panel;

        /// <summary>An app that is launched normally but belongs with the TV's own controls (the Samsung Home behind Settings).</summary>
        public readonly bool SystemApp;

        /// <summary>A function of the TV itself (Settings, Source) rather than an app to launch.</summary>
        public bool IsSystem { get { return Key != null || Panel != null || SystemApp; } }

        /// <summary>
        /// Absolute path of the app's own icon, as Samsung's registry holds it; null when the icon
        /// is the pre-made res/icons/slug.png. The dock rounds it and sets loose logos on a tile.
        /// </summary>
        public readonly string IconPath;

        /// <summary>
        /// Id of an app to kill just before this one is launched (for example YouTube's own process, which
        /// gets in the way of TizenTube); null when nothing needs to be closed first.
        /// </summary>
        public readonly string KillFirst;

        /// <summary>
        /// True when a Vetro plugin has taken this tile over (seventh column "shard"): the dock asks Vetro to start the
        /// app, and Vetro asks the plugin. Only this flag comes from the list; nothing a plugin wrote is ever run.
        /// </summary>
        public readonly bool ViaShard;

        /// <summary>
        /// The key Vetro knows this tile by in the user's own row (eighth column: <c>app:id</c>, <c>live:RF</c>, <c>source:13</c>), sent back when
        /// the user moves it, takes it out or adds it from All apps; null in a list written by an older Vetro (the row cannot be edited then).
        /// </summary>
        public readonly string RowKey;

        /// <summary>
        /// The app's HbbTV link (ninth column; package metadata http://samsung.com/tv/metadata/hbbtv.link), or null. Such an app (SVT Play)
        /// is only a doorway: Samsung's Home sends the link to the HbbTV app instead of starting the widget (#200, by genesai).
        /// </summary>
        public readonly string HbbtvLink;

        /// <summary>
        /// Samsung's physical-input icon (tenth column), passed to tv-viewer when selecting a source. This is separate
        /// from <see cref="IconPath"/>: disabling Samsung artwork on the dock must not change input switching.
        /// </summary>
        public readonly string SourceIcon;

        /// <summary>
        /// The mount point of the USB drive this tile opens in Samsung's My Contents (<see cref="AppId"/>), as Samsung's own Source tile for
        /// that drive does; null for every other tile. Set only by <see cref="UsbSources.Expand"/>, from the TV's mount table, never from a list.
        /// </summary>
        public readonly string UsbPath;

        /// <summary>
        /// The Sources list's <c>usb:appId</c> line: not a tile itself but the place where the USB drives plugged in now go, one tile each
        /// (<see cref="UsbSources.Expand"/>), opened with that app.
        /// </summary>
        public readonly bool UsbTemplate;

        /// <summary>
        /// The id of a custom tile (app id <c>tile:&lt;id&gt;</c>, made in the dashboard's Launcher &gt; Tiles), or null. Such a tile has no app of its
        /// own: the dock tells Vetro it was pressed (POST api/tile), and Vetro carries out the actions the user chose for it.
        /// </summary>
        public readonly string Tile;

        /// <summary>
        /// The service id of an antenna channel to land on when switching to the TV source (eleventh column; Vetro reads it from the TV's own
        /// channel database, app/service/dock-catalog.js), or null. Samsung's own live TV app answers "switch to source 0" with nothing at all
        /// while it is already on that source with a Samsung TV Plus channel playing ("Invalid source type or same source"), so the request
        /// carries this id (change_source_with_svcid) to tune the tuner as well. Used only with <see cref="SourceType"/> 0; a signed 64-bit
        /// value, as the database holds it (SRV.srvId).
        /// </summary>
        public readonly string SourceSvcId;

        /// <summary>
        /// The Samsung TV Plus tile that opens Samsung's live TV app and asks Vetro TV Tuner for a TV Plus channel (twelfth column <c>tvplus</c>;
        /// Vetro writes it only when the TV has TV Plus channels and no standalone TV Plus app, app/service/dock-catalog.js). Only on a plain
        /// line that opens <c>org.tizen.tv-viewer</c>; without a tuner listening the tile does what it always did.
        /// </summary>
        public readonly bool TvPlusTuner;

        /// <summary>
        /// The label as the screen shows it. Only the launcher's own names are in the TV's language (<see cref="Lang"/>), and only while the
        /// tile still has that name: an app's name and a name the user chose stay as they are.
        /// </summary>
        public string Name
        {
            get
            {
                bool own = (Slug == "settings" && Label == "Settings") || (Slug == "store" && Label == "App store")
                    || (Slug == "livetv" && Label == "Live TV") || (Slug == "allapps" && Label == "All apps");
                return own ? Lang.T(Label) : Label;
            }
        }

        public AppEntry(string slug, string label, string appId, string fallbackAppId)
            : this(slug, label, appId, fallbackAppId, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key)
            : this(slug, label, appId, fallbackAppId, key, -1, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, false) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, systemApp, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp, string iconPath)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, systemApp, iconPath, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp, string iconPath, string killFirst)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, systemApp, iconPath, killFirst, false) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp, string iconPath, string killFirst, bool viaShard)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, systemApp, iconPath, killFirst, viaShard, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp, string iconPath, string killFirst, bool viaShard, string rowKey)
            : this(slug, label, appId, fallbackAppId, key, sourceType, panel, systemApp, iconPath, killFirst, viaShard, rowKey, null) { }

        public AppEntry(string slug, string label, string appId, string fallbackAppId, string key, int sourceType, string panel, bool systemApp, string iconPath, string killFirst, bool viaShard, string rowKey, string hbbtvLink, string sourceIcon = null,
            string usbPath = null, bool usbTemplate = false, string tile = null, string sourceSvcId = null, bool tvPlusTuner = false)
        {
            Slug = slug; Label = label; AppId = appId; FallbackAppId = fallbackAppId; Key = key;
            SourceType = sourceType; Panel = panel; SystemApp = systemApp; IconPath = iconPath; KillFirst = killFirst; ViaShard = viaShard; RowKey = rowKey; HbbtvLink = hbbtvLink; SourceIcon = sourceIcon;
            UsbPath = usbPath; UsbTemplate = usbTemplate; Tile = tile; SourceSvcId = sourceSvcId; TvPlusTuner = tvPlusTuner;
        }
    }

    internal sealed class CatalogResult
    {
        public readonly AppEntry[] Entries;
        public readonly string[] Problems;
        public CatalogResult(AppEntry[] entries, string[] problems) { Entries = entries; Problems = problems; }
    }

    /// <summary>
    /// Parses the app list written by tools/gen-apps.py. One tab-separated entry per line:
    /// <c>slug TAB label TAB appId [TAB fallbackAppId [TAB iconPath [TAB killFirstAppId [TAB hbbtvLink]]]]</c>, where the third field may also be
    /// <c>key:XF86Menu</c> (inject that remote key; the fourth field is then an app to open if the
    /// key tool is missing), <c>source:13</c> (switch to that input) or <c>panel:inputs</c> (open
    /// that dock page) or <c>sys:appId</c> (launch that app, drawn as a system control) or <c>usb:appId</c> (Sources only: one tile per USB
    /// drive plugged in, opened with that app, see <see cref="UsbSources"/>); the tenth field is a source icon and the eleventh the
    /// service id the TV source lands on; the twelfth is <c>tvplus</c> on the Samsung TV Plus tile that asks Vetro TV Tuner for a TV Plus channel
    /// (<see cref="AppEntry.TvPlusTuner"/>). Blank lines and lines starting with '#' are ignored. Bad lines are skipped and reported, never fatal: a launcher
    /// that refuses to start because of one typo would leave the TV without a home.
    /// </summary>
    internal static class Catalog
    {
        /// <summary>The live TV app the <c>tvplus</c> word belongs with.</summary>
        public const string ViewerAppId = "org.tizen.tv-viewer";
        public const string TvPlusTunerWord = "tvplus";

        public const int MaxEntries = 40;

        // Plain character checks: a Regex here would pull in the regex engine (and, compiled,
        // generate IL) just to validate a dozen short strings at startup.
        private static bool Chars(string s, int max, bool upper, bool dot)
        {
            if (s.Length == 0 || s.Length > max) return false;
            foreach (char c in s)
            {
                bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-'
                          || (upper && c >= 'A' && c <= 'Z') || (dot && c == '.');
                if (!ok) return false;
            }
            return true;
        }

        private static bool IsSlug(string s) { return Chars(s, 40, false, false); }

        private const string DevicePictureDir = "/usr/apps/com.samsung.tv.theme-resource/shared/res/PRINCIPLE/NONFLUX/icon/r_icon_device_m/";

        private static readonly string[] IconRoots =
        {
            "/opt/share/webappservice/apps_icon/", "/opt/usr/apps/", "/usr/apps/",
            // Samsung's pictures of the devices it recognises on an input (consoles, boxes): an HDMI tile with Samsung's images (#297).
            "/usr/share/canalysis/Icon/",
            "/opt/usr/home/owner/share/vetro-icon-"   // a picture the user uploaded for a tile of the row, in the dashboard (dock-catalog.js picturePath)
        };

        /// <summary>
        /// A PNG under one of the places the TV keeps app icons. The path is only ever opened as a
        /// file, but it comes from a file other software can write, so it is kept to plain names.
        /// </summary>
        public static bool ValidIconPath(string s)
        {
            if (s == null || s.Length == 0 || s.Length > 200) return false;
            // WebP only for Samsung's device pictures from Tizen 9 on (the twin of the SVG its cache names, #297); a file that does not load
            // leaves the tile with Vetro's own icon.
            bool webp = s.EndsWith(".webp", StringComparison.Ordinal) && s.StartsWith(DevicePictureDir, StringComparison.Ordinal);
            if (!webp && !s.EndsWith(".png", StringComparison.Ordinal)) return false;
            if (s.Contains("..") || s.Contains("//")) return false;
            foreach (char c in s)
            {
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.' || c == '/';
                if (!ok) return false;
            }
            foreach (string root in IconRoots) if (s.StartsWith(root, StringComparison.Ordinal)) return true;
            return false;
        }

        /// <summary>A physical source icon from Samsung's installed package resources. SVG and WebP are valid for tv-viewer even
        /// though the dock's own artwork renderer accepts PNG only.</summary>
        public static bool ValidSourceIconPath(string s)
        {
            if (s == null || s.Length == 0 || s.Length > 240) return false;
            if (!(s.EndsWith(".png", StringComparison.Ordinal) || s.EndsWith(".svg", StringComparison.Ordinal) || s.EndsWith(".webp", StringComparison.Ordinal))) return false;
            if (!(s.StartsWith("/usr/apps/", StringComparison.Ordinal) || s.StartsWith("/opt/usr/apps/", StringComparison.Ordinal))) return false;
            if (s.Contains("..") || s.Contains("//")) return false;
            foreach (char c in s)
            {
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.' || c == '/';
                if (!ok) return false;
            }
            return true;
        }
        private static bool IsAppId(string s) { return Chars(s, 120, true, true); }

        /// <summary>
        /// A channel service id as the TV's channel database holds it (SRV.srvId): a signed 64-bit number, so an optional minus sign and
        /// digits only, and nothing that a native extra-data value or a log line could not carry. It is never put on a command line, but it
        /// comes from a file other software can write, so it is parsed as a number and formatted back from one.
        /// </summary>
        public static bool TryServiceId(string s, out long value)
        {
            value = 0;
            if (s == null || s.Length == 0 || s.Length > 20) return false;
            if (s[0] == '+') return false;      // as the source number only takes plain digits: no leading plus, so one id has one text
            // long.TryParse with AllowLeadingSign: no thousands separators, no white space, no hexadecimal; the sign keeps the
            // negative ids the firmware really uses (the column is signed, never cast to an unsigned value here).
            return long.TryParse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out value);
        }

        /// <summary>The service id written back as plain digits (with its sign), or null when the text is not one.</summary>
        public static string ServiceId(string s)
        {
            long value;
            return TryServiceId(s, out value) ? value.ToString(CultureInfo.InvariantCulture) : null;
        }

        /// <summary>
        /// A row key as Vetro writes it: <c>app:</c> and an app id, <c>live:</c> and capitals, <c>source:</c> and digits, or <c>tile:</c> and a custom tile's id. It goes into a
        /// command line (the row sent back to Vetro), so nothing else passes.
        /// </summary>
        public static bool ValidRowKey(string s)
        {
            if (s == null) return false;
            if (s.StartsWith("app:", StringComparison.Ordinal)) return IsAppId(s.Substring(4));
            if (s.StartsWith("tile:", StringComparison.Ordinal)) return IsTileId(s.Substring(5));
            if (s.StartsWith("live:", StringComparison.Ordinal))
            {
                string v = s.Substring(5);
                if (v.Length == 0 || v.Length > 12) return false;
                foreach (char c in v) if (c < 'A' || c > 'Z') return false;
                return true;
            }
            int n;
            return s.StartsWith("source:", StringComparison.Ordinal) && IsSourceType(s.Substring(7), out n);
        }

        /// <summary>
        /// An http(s) link of plain URL characters: no spaces, quotes, backslashes or control characters. The dock only
        /// passes it to app_control as data, never to a shell; the service applies the same rule (hbbtv-link.js).
        /// </summary>
        public static bool ValidHbbtvLink(string s)
        {
            if (s == null) return false;
            int start = s.StartsWith("https://", StringComparison.Ordinal) ? 8 : s.StartsWith("http://", StringComparison.Ordinal) ? 7 : -1;
            if (start < 0 || s.Length == start || s.Length - start > 500) return false;
            for (int i = start; i < s.Length; i++)
            {
                char c = s[i];
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || "._~:/?#[]@!$&()*+,;=%-".IndexOf(c) >= 0;
                if (!ok) return false;
            }
            return true;
        }
        /// <summary>True for a plain Tizen app id (letters, digits, dot, dash, underscore): safe to put on a command line.</summary>
        public static bool ValidAppId(string s) { return s != null && IsAppId(s); }
        public static bool ValidSlug(string s) { return s != null && IsSlug(s); }

        /// <summary>A custom tile's id: lower-case letters, digits and '-', at most 24 (dock-catalog.js TILE_ID). It goes into a URL as it is.</summary>
        public static bool IsTileId(string s)
        {
            if (s == null || s.Length == 0 || s.Length > 24) return false;
            foreach (char c in s) if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
            return true;
        }
        // Plain digits, at most five: it is only ever formatted back into a number string.
        private static bool IsSourceType(string s, out int value)
        {
            value = 0;
            if (s.Length == 0 || s.Length > 5) return false;
            foreach (char c in s)
            {
                if (c < '0' || c > '9') return false;
                value = value * 10 + (c - '0');
            }
            return true;
        }

        // Letters and digits only: the name ends up on a command line, so nothing else may pass.
        private static bool IsKeyName(string s)
        {
            if (s.Length == 0 || s.Length > 32) return false;
            foreach (char c in s)
                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) return false;
            return true;
        }

        public static CatalogResult Parse(string text)
        {
            var entries = new List<AppEntry>();
            var problems = new List<string>();
            var seen = new HashSet<string>();
            string[] lines = (text ?? "").Replace("\r", "").Split('\n');
            for (int n = 0; n < lines.Length; n++)
            {
                string line = lines[n];
                if (line.Trim().Length == 0 || line.TrimStart().StartsWith("#", StringComparison.Ordinal)) continue;
                string[] f = line.Split('\t');
                if (f.Length < 3) { problems.Add("line " + (n + 1) + ": expected slug, label, appId"); continue; }
                string slug = f[0].Trim(), label = f[1].Trim(), appId = f[2].Trim();
                string fallback = f.Length > 3 ? f[3].Trim() : "";
                string icon = f.Length > 4 ? f[4].Trim() : "";
                string killFirst = f.Length > 5 ? f[5].Trim() : "";
                string via = f.Length > 6 ? f[6].Trim() : "";     // "shard", or blank; anything else is a later version's word and is ignored
                string rowKey = f.Length > 7 ? f[7].Trim() : "";  // the row key; a bad one only means this tile cannot be edited
                string hbbtvLink = f.Length > 8 ? f[8].Trim() : ""; // #200: the HbbTV link of an app that is only a doorway (SVT Play)
                string sourceIcon = f.Length > 9 ? f[9].Trim() : ""; // Samsung's source icon, independent of dock artwork
                string sourceSvcId = f.Length > 10 ? f[10].Trim() : ""; // the antenna channel the TV source lands on (source 0 only)
                string tvPlusWord = f.Length > 11 ? f[11].Trim() : "";
                string key = null, panel = null, tile = null;
                int sourceType = -1;
                bool special = false, systemApp = false, usbTemplate = false;
                if (appId.StartsWith("usb:", StringComparison.Ordinal))
                {
                    appId = appId.Substring(4);     // the app that opens a drive (Samsung's My Contents); checked as an app id below
                    usbTemplate = true;
                }
                else if (appId.StartsWith("sys:", StringComparison.Ordinal))
                {
                    appId = appId.Substring(4);     // a normal app launch, shown as a system control
                    systemApp = true;
                }
                else if (appId.StartsWith("key:", StringComparison.Ordinal))
                {
                    key = appId.Substring(4);
                    if (!IsKeyName(key)) { problems.Add("line " + (n + 1) + ": bad key name"); continue; }
                    special = true;
                }
                else if (appId.StartsWith("source:", StringComparison.Ordinal))
                {
                    if (!IsSourceType(appId.Substring(7), out sourceType)) { problems.Add("line " + (n + 1) + ": bad source number"); continue; }
                    special = true;
                }
                else if (appId.StartsWith("tile:", StringComparison.Ordinal))
                {
                    tile = appId.Substring(5);
                    if (!IsTileId(tile)) { problems.Add("line " + (n + 1) + ": bad tile id"); continue; }
                    special = true;
                }
                else if (appId.StartsWith("panel:", StringComparison.Ordinal))
                {
                    panel = appId.Substring(6);
                    if (!IsSlug(panel)) { problems.Add("line " + (n + 1) + ": bad panel name"); continue; }
                    special = true;
                }
                if (special)
                {
                    appId = fallback;       // the app (if any) is only the fallback
                    fallback = "";
                }
                if (!IsSlug(slug)) { problems.Add("line " + (n + 1) + ": bad slug"); continue; }
                if (label.Length == 0 || label.Length > 40) { problems.Add("line " + (n + 1) + ": bad label"); continue; }
                if (!(special && appId.Length == 0) && !IsAppId(appId)) { problems.Add("line " + (n + 1) + ": bad appId"); continue; }
                if (fallback.Length > 0 && !IsAppId(fallback)) { problems.Add("line " + (n + 1) + ": bad fallback appId"); continue; }
                if (icon.Length > 0 && !ValidIconPath(icon)) { problems.Add("line " + (n + 1) + ": bad icon path"); continue; }
                if (killFirst.Length > 0 && !IsAppId(killFirst)) { problems.Add("line " + (n + 1) + ": bad kill-first app id"); continue; }
                if (usbTemplate && (fallback.Length > 0 || icon.Length > 0 || killFirst.Length > 0)) { problems.Add("line " + (n + 1) + ": a USB line takes no fallback, icon or app to close"); continue; }
                if (hbbtvLink.Length > 0 && (special || systemApp || usbTemplate || !ValidHbbtvLink(hbbtvLink))) { problems.Add("line " + (n + 1) + ": bad HbbTV link"); continue; }
                if (sourceIcon.Length > 0 && (sourceType < 0 || !ValidSourceIconPath(sourceIcon))) { problems.Add("line " + (n + 1) + ": bad source icon path"); continue; }
                // Only the TV source has channels: an id on any other line is a mistake, and an unusable one is dropped (the tile still
                // switches, exactly as it did before the column existed) rather than taking the line, and with it the tile, away.
                if (sourceSvcId.Length > 0 && sourceType != 0) { problems.Add("line " + (n + 1) + ": a service id belongs to the TV source only"); continue; }
                string svcId = sourceSvcId.Length > 0 ? ServiceId(sourceSvcId) : null;
                if (sourceSvcId.Length > 0 && svcId == null) problems.Add("line " + (n + 1) + ": bad service id, the TV source switches without one");
                if (!seen.Add(slug)) { problems.Add("line " + (n + 1) + ": duplicate slug " + slug); continue; }
                if (entries.Count >= MaxEntries) { problems.Add("line " + (n + 1) + ": more than " + MaxEntries + " entries, ignored"); continue; }
                bool viaShard = via == "shard" && !special && !systemApp && !usbTemplate && appId.Length > 0;   // a plain app tile only
                bool tvPlusTuner = tvPlusWord == TvPlusTunerWord && !special && !systemApp && !usbTemplate && !viaShard && appId == ViewerAppId && fallback.Length == 0
                    && killFirst.Length == 0 && hbbtvLink.Length == 0;
                if (tvPlusWord == TvPlusTunerWord && !tvPlusTuner) problems.Add("line " + (n + 1) + ": the TV Plus word belongs to the live TV app's own tile, the tile opens its app as before");
                // A drive comes and goes, so its tiles never go in the user's row: the USB line carries no row key.
                entries.Add(new AppEntry(slug, label, appId.Length > 0 ? appId : null, fallback.Length > 0 ? fallback : null, key, sourceType, panel, systemApp, icon.Length > 0 ? icon : null, killFirst.Length > 0 ? killFirst : null, viaShard,
                    ValidRowKey(rowKey) && !usbTemplate ? rowKey : null, hbbtvLink.Length > 0 ? hbbtvLink : null, sourceIcon.Length > 0 ? sourceIcon : null, null, usbTemplate, tile, svcId, tvPlusTuner));
            }
            return new CatalogResult(entries.ToArray(), problems.ToArray());
        }

        /// <summary>
        /// Index of the first of a run of system entries that ends the list (the dock draws a divider
        /// before it), or -1 when there are none, they are all of it, or they are not at the end.
        /// </summary>
        public static int GroupStart(AppEntry[] entries)
        {
            int g = entries.Length;
            while (g > 0 && entries[g - 1].IsSystem) g--;
            return g > 0 && g < entries.Length ? g : -1;
        }

        /// <summary>TV and the four HDMI inputs; used when res/inputs.tsv is missing or empty.</summary>
        public static AppEntry[] BuiltInInputs()
        {
            return new[]
            {
                new AppEntry("in-tv", "TV", null, null, null, 0, null),
                new AppEntry("in-hdmi1", "HDMI 1", null, null, null, 13, null),
                new AppEntry("in-hdmi2", "HDMI 2", null, null, null, 14, null),
                new AppEntry("in-hdmi3", "HDMI 3", null, null, null, 15, null),
                new AppEntry("in-hdmi4", "HDMI 4", null, null, null, 16, null),
            };
        }

        /// <summary>The All apps page when Vetro wrote no list for it: only its two pills, Settings and the App store.</summary>
        public static AppEntry[] BuiltInAllApps()
        {
            return new[]
            {
                new AppEntry("settings", "Settings", "org.tizen.menu", null, "XF86SysMenu", -1, null),
                new AppEntry("store", "App store", "com.samsung.tv.store", null, null, -1, null, true),
            };
        }

        /// <summary>Samsung's own preinstalled apps only; used when res/apps.tsv is missing or empty.</summary>
        public static AppEntry[] BuiltIn()
        {
            return new[]
            {
                // Samsung TV Plus: the standalone TV Plus app has an id of its own, which is different on every region and account, so
                // only Vetro's own list can name it (app/service/dock-catalog.js resolves it from the firmware's
                // db/tvplus/equivalent_appid_mapping). Without that list the tile is Samsung's live TV app, as before.
                new AppEntry("tvplus", "Samsung TV Plus", "org.tizen.tv-viewer", null),
                // Live TV is the TV source, as the TV entry of the Sources page is (BuiltInInputs): asking for Samsung's live TV app by
                // its id only brings it to the front, which does nothing at all while it is already the app in front.
                new AppEntry("livetv", "Live TV", null, null, null, 0, null),
                new AppEntry("netflix", "Netflix", "org.tizen.netflix-app", null),
                new AppEntry("prime", "Prime Video", "org.tizen.primevideo", null),
                new AppEntry("appletv", "Apple TV", "com.samsung.tv.aria-video", null),
            };
        }
    }
}
