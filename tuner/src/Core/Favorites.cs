using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;

namespace Tuner.Core
{
    /// <summary>
    /// The channels the viewer marked, in a JSON array of keys in a file (vetro-tuner-favorites.json). A channel is known by what it is, never by
    /// its number (playlists renumber): an IPTV channel by its guide id and name, a broadcast one by its DVB triplet (or, without one, its service id).
    /// A file that is missing, unreadable or not an array is an empty set; a save that fails keeps the set in memory.
    /// The older IPTV tuner kept an IPTV channel as "iptv:" and its name in lower case: those keys still mark the channel with that name, and are
    /// dropped when it is unmarked.
    /// </summary>
    internal sealed class Favorites
    {
        /// <summary>The most channels kept: a file edited by hand cannot grow the set without bound.</summary>
        public const int Max = 500;

        private readonly HashSet<string> _keys = new HashSet<string>(StringComparer.Ordinal);
        private readonly string _path;

        public Favorites(string path)
        {
            _path = path;
            Load();
        }

        public int Count { get { return _keys.Count; } }

        public static string KeyOf(Channel c)
        {
            if (c == null) return null;
            if (c.Iptv != null) return "iptv:" + c.Iptv.Key.Replace('\n', '|');
            if (c.Onid >= 0 && c.Tsid >= 0 && c.Sid >= 0) return "dvb:" + c.Onid + "." + c.Tsid + "." + c.Sid;
            return "tv:" + c.Id.ToString("x");
        }

        public bool Has(Channel c)
        {
            string k = KeyOf(c);
            if (k == null) return false;
            string old = OldKeyOf(c);
            return _keys.Contains(k) || (old != null && _keys.Contains(old));
        }

        private static string OldKeyOf(Channel c) { return c.Iptv == null ? null : "iptv:" + (c.Name ?? "").Trim().ToLowerInvariant(); }

        /// <summary>Marks the channel if it was not marked, else unmarks it; saves; returns whether it is a favourite now (false too when the set is full).</summary>
        public bool Toggle(Channel c)
        {
            string k = KeyOf(c);
            if (k == null) return false;
            bool now;
            string old = OldKeyOf(c);
            bool removed = _keys.Remove(k);
            if (old != null && _keys.Remove(old)) removed = true;
            if (removed) now = false;
            else if (_keys.Count >= Max) return false;
            else { _keys.Add(k); now = true; }
            c.Favorite = now;
            Save();
            return now;
        }

        /// <summary>Sets <see cref="Channel.Favorite"/> on each channel of the list from the saved set.</summary>
        public void Mark(IEnumerable<Channel> channels)
        {
            foreach (Channel c in channels) if (c != null) c.Favorite = Has(c);
        }

        /// <summary>The favourites among <paramref name="all"/>, as a list of their own with <paramref name="currentId"/> (if it is one of them) current.</summary>
        public ChannelList Of(ChannelList all, ulong currentId)
        {
            var picked = new List<Channel>();
            if (all != null) for (int i = 0; i < all.Count; i++) if (Has(all[i])) picked.Add(all[i]);
            var list = new ChannelList(picked);
            if (currentId != 0) list.SetCurrent(currentId);
            return list;
        }

        private void Load()
        {
            if (_path == null) return;
            try
            {
                using (JsonDocument doc = JsonDocument.Parse(File.ReadAllText(_path)))
                    foreach (JsonElement item in doc.RootElement.EnumerateArray())
                        if (item.ValueKind == JsonValueKind.String && _keys.Count < Max) _keys.Add(item.GetString());
            }
            catch (Exception) { }
        }

        private void Save()
        {
            if (_path == null) return;
            try
            {
                var keys = new List<string>(_keys);
                keys.Sort(StringComparer.Ordinal);
                string temp = _path + ".new";
                File.WriteAllText(temp, JsonSerializer.Serialize(keys), new UTF8Encoding(false));
                File.Move(temp, _path, true);
            }
            catch (Exception) { }
        }
    }
}
