using System;
using System.Text.Json;

namespace Tuner.Core
{
    /// <summary>
    /// The channel logos of Samsung TV Plus (virtual) channels. The TV's own live TV app takes them from the slive daemon, which saves them in
    /// <c>shared/slive/data/logos/tvplus</c> as <c>&lt;size&gt;_&lt;file&gt;</c>: "180x180_DEAJ3200004UF_20260210T035718.png" (also 200x72_ and
    /// 70_ of the same name). The channel list carries the address in the <c>OnTVJsonMeta</c> column of the channel, a JSON text with
    /// <c>"logo_url":"…/sourcelogo/vc/%02d/DEAJ3200004UF_20260210T035718.png"</c> (and "service_id"), so the file name follows from the column
    /// alone — no table of the slive daemon and no download is needed. The square 180x180 file is the one the tuner draws (its logo is a square).
    /// </summary>
    internal static class TvPlusLogo
    {
        public const string Size = "180x180";

        /// <summary>The logo address in a channel's OnTVJsonMeta text, or "" when it has none (an antenna channel has no such column).</summary>
        public static string LogoUrl(string meta)
        {
            if (string.IsNullOrEmpty(meta)) return "";
            try
            {
                using (JsonDocument doc = JsonDocument.Parse(meta))
                {
                    JsonElement v;
                    if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("logo_url", out v) && v.ValueKind == JsonValueKind.String)
                        return v.GetString() ?? "";
                }
            }
            catch (JsonException) { }
            return "";
        }

        /// <summary>
        /// The file name the TV saves the logo as: "180x180_" and the file name of the address. "…/vc/%02d/DEAJ3200004UF_20260210T035718.png"
        /// gives "180x180_DEAJ3200004UF_20260210T035718.png". Null when the address has no usable file name.
        /// </summary>
        public static string CacheFile(string logoUrl)
        {
            if (string.IsNullOrEmpty(logoUrl)) return null;
            string s = logoUrl;
            int q = s.IndexOf('?');
            if (q >= 0) s = s.Substring(0, q);
            int slash = s.LastIndexOf('/');
            string file = slash >= 0 ? s.Substring(slash + 1) : s;
            if (file.Length == 0 || file.Length > 100) return null;
            foreach (char ch in file)
                if (!(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '.' || ch == '_' || ch == '-')) return null;
            return Size + "_" + file;
        }
    }
}
