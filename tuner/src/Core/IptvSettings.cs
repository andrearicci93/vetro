using System;
using System.IO;
using System.Text.Json;

namespace Tuner.Core
{
    /// <summary>
    /// The IPTV settings file (the service passes it as --iptv; without the file the tuner is what it always was):
    /// {"mode":"m3u","url":"http://host/lineup.m3u","guide":"","only":true,"playlistNumbers":true,"start":1}.
    /// mode "m3u" reads the playlist at url; guide overrides the guide the playlist names (empty: use that one); only leaves out the TV's own channels;
    /// playlistNumbers makes the number typed on the remote the playlist's tvg-chno (otherwise the channels are numbered from start).
    /// Other keys (a provider's login of an older file, "sourceMode") are ignored and never logged.
    /// </summary>
    internal sealed class IptvSettings
    {
        public const string ModeM3u = "m3u";

        public string Mode = "";
        public string Url = "";
        public string Guide = "";
        public bool Only;
        public bool PlaylistNumbers;
        public int Start = 1;

        /// <summary>True when the file asks for something this tuner can do: a playlist address that is an http(s) one.</summary>
        public bool Usable { get { return Mode == ModeM3u && IptvPlaylist.HttpUri(Url) != null; } }

        public static IptvSettings Parse(string json)
        {
            using (JsonDocument doc = JsonDocument.Parse(json))
            {
                JsonElement root = doc.RootElement;
                var s = new IptvSettings { Mode = Text(root, "mode"), Url = Text(root, "url"), Guide = Text(root, "guide") };
                s.Only = Text(root, "only") == "true";
                s.PlaylistNumbers = Text(root, "playlistNumbers") == "true";
                int start;
                if (int.TryParse(Text(root, "start"), out start)) s.Start = Math.Max(1, Math.Min(IptvPlaylist.MaxNumber, start));
                return s;
            }
        }

        public static IptvSettings Read(string path) { return Parse(File.ReadAllText(path)); }

        /// <summary>A value as text, whatever the file wrote it as (true, "true", 1); "" when it is missing.</summary>
        private static string Text(JsonElement obj, string key)
        {
            JsonElement v;
            if (obj.ValueKind != JsonValueKind.Object || !obj.TryGetProperty(key, out v)) return "";
            switch (v.ValueKind)
            {
                case JsonValueKind.String: return v.GetString() ?? "";
                case JsonValueKind.True: return "true";
                case JsonValueKind.False: return "false";
                case JsonValueKind.Number: return v.GetRawText();
                default: return "";
            }
        }
    }
}
