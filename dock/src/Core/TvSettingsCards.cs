using System;
using System.Collections.Generic;
using System.Globalization;

namespace Launcher.Core
{
    /// <summary>One row of a choice card (Picture mode, Sleep timer, a Shard card): what it says, what choosing it sets, and whether it is the current one.</summary>
    internal sealed class ChoiceRow
    {
        public string Label;
        public int Value;
        public bool Active;
        /// <summary>A Shard card's own name for the row (what a choice sends back); null on the TV's own cards.</summary>
        public string Id;
        /// <summary>Optional right-aligned value label shown instead of the tick mark (for example Energy saving's current state).</summary>
        public string RightText;
        /// <summary>True when a right-aligned toggle value is in its active/on state (independent of <see cref="Active"/>).</summary>
        public bool RightActive;
        /// <summary>True when a thin horizontal rule separates this row from the rows above it.</summary>
        public bool DividerAbove;
    }

    /// <summary>What a choice card shows after a read: its rows, a line for the header, and whether the rows can be chosen.</summary>
    internal sealed class ChoiceState
    {
        public List<ChoiceRow> Rows = new List<ChoiceRow>();
        public string Note = "";
        /// <summary>False: the rows are only shown (the TV's own menu holds the setting now, or nothing could be read).</summary>
        public bool Choosable = true;
    }

    /// <summary>
    /// The Picture mode card. The mode belongs to Samsung's AV output daemon (avocd), on D-Bus: the current mode is read with
    /// <c>GetPictureMode i 1</c>, each candidate is offered when <c>CheckPictureModeByMode i id</c> answers 1, and a choice is set with
    /// <c>SetPictureMode ii id 1</c> (saved for the current source, as Samsung's own menu does). The candidates and their order are
    /// Samsung's own list (its Settings panel); the HDR variants share the SDR names, since the TV offers one or the other. A mode that is
    /// not offered (Game, See colours, a dimmed mode) locks the list, as on Samsung's own menu. Read on a Q80A; setting is not tried yet.
    /// </summary>
    internal static class PictureModes
    {
        // Samsung's order (Dynamic, Standard, Eco, Natural, Movie, Calibrated, Filmmaker); variants share their mode's name and the TV offers
        // one of them at a time. Eco (65552 and its HDR / PC ids) and Dynamic HDR exist on 2022+ firmware, Adaptive Picture can be chosen on 2022+
        // (dimmed on 2021); CheckPictureModeByMode decides what is offered, so an id a TV does not know is simply never listed.
        public static readonly int[] Candidates = { 65536, 393224, 65541, 65537, 393216, 458753, 458756, 65552, 393227, 458775, 458776, 65542, 65538, 393217,
            65539, 65540, 393218, 393219, 589824, 589825, 655360, 655361 };

        /// <summary>
        /// "NewHome": the mode Samsung's Home (csfs) sets while it is the full-screen app, and clears when another app takes over (read from
        /// the 2022 and 2024 firmware on 2026-11-19). Samsung's own list shows it as Standard. SUPERSEDES the reading of 327705 as Filmmaker
        /// Mode turned on by the content. Read with nothing ticked and the list left choosable: it can stay on when Vetro's launcher stands in
        /// for Samsung's Home, and choosing a mode is how to leave it.
        /// </summary>
        public const int NewHome = 327705;

        public static string Name(int id)
        {
            switch (id)
            {
                case 65536: case 393224: return "Dynamic";
                case 65541: return "Entertain";
                case 65537: case 393216: case 458753: case 458756: case NewHome: return "Standard";
                case 65552: case 393227: case 458775: case 458776: return "Eco";
                case 65542: return "Natural";
                case 65538: case 393217: return "Movie";
                case 65539: case 393218: return "Calibrated Night";
                case 65540: case 393219: return "Calibrated Day";
                case 589824: case 589825: return "Adaptive Picture";
                case 655360: case 655361: return "Filmmaker Mode";
                case 65547: case 393222: return "Game";
                case 327687: return "See colours";
                default: return null;
            }
        }

        private const string Avoc = "busctl call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl ";

        // The reads give up after 3 s each (busctl waits 25 s by default): with avocd stuck, the 14 calls of one opening
        // would otherwise keep the card "Reading…" for minutes. The set keeps the default: the switch itself may take a moment.
        private const string AvocRead = "busctl --timeout=3 call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl ";

        public const int EnergySavingBase = 1000;
        public static readonly string[] EnergySavingNames = { "Off", "Low", "Medium", "High" };

        public static string EnergySavingName(int level)
        {
            return level >= 0 && level < EnergySavingNames.Length ? EnergySavingNames[level] : null;
        }

        public static int NextEnergySaving(int level)
        {
            if (level < 0 || level >= EnergySavingNames.Length) return -1;
            return (level + 1) % EnergySavingNames.Length;
        }

        public static bool IsEnergySavingValue(int value)
        {
            return value >= EnergySavingBase && value < EnergySavingBase + EnergySavingNames.Length;
        }

        public static string GetCommand() { return AvocRead + "GetPictureMode i 1"; }

        /// <summary>One dbus-send call checking all 22 candidates in ~35 ms (busctl fails on Tizen 9 aii serialization).</summary>
        public static string CheckGroupCommand()
        {
            var ids = new string[Candidates.Length];
            for (int i = 0; i < Candidates.Length; i++) ids[i] = Candidates[i].ToString(CultureInfo.InvariantCulture);
            return "dbus-send --system --reply-timeout=3000 --print-reply=literal --dest=org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl.CheckPictureModeByGroup array:int32:" +
                string.Join(",", ids) + " int32:" + Candidates.Length.ToString(CultureInfo.InvariantCulture);
        }

        /// <summary>Combines GetPictureMode with CheckPictureModeByGroup into one shell round-trip.</summary>
        public static string GetAndCheckGroupCommand()
        {
            return "{ " + GetCommand() + " || echo x; echo __GROUP__; " + CheckGroupCommand() + " || echo x; }";
        }

        /// <summary>Reads current PictureMode, Energy saving capability/level, and CheckPictureModeByGroup in one shell round-trip.</summary>
        public static string GetWithEnergyCommand()
        {
            return "{ " + AvocRead + "GetPictureMode i 1 || echo x; " + AvocRead + "CheckEnergySaving || echo x; " + AvocRead + "GetEnergySaving i 1 || echo x; }";
        }

        public static string GetAndCheckGroupWithEnergyCommand()
        {
            return "{ " + AvocRead + "GetPictureMode i 1 || echo x; " + AvocRead + "CheckEnergySaving || echo x; " + AvocRead + "GetEnergySaving i 1 || echo x; echo __GROUP__; " + CheckGroupCommand() + " || echo x; }";
        }

        /// <summary>
        /// Parses <c>dbus-send --print-reply=literal</c> output from <c>CheckPictureModeByGroup</c> into busctl-style
        /// <c>"i &lt;n&gt;\n"</c> lines. Returns <c>null</c> unless the reply ends with <c>int32 0</c> and contains all
        /// <see cref="Candidates"/> values (avocd truncates and returns -1 if any ID fails its boundary check on older TVs).
        /// </summary>
        public static string ParseGroupReply(string output)
        {
            if (string.IsNullOrEmpty(output)) return null;
            string[] lines = output.Replace("\r", "").Split('\n');
            bool inArray = false, arrayDone = false, seenEndRc = false;
            var values = new List<int>(Candidates.Length);
            for (int i = 0; i < lines.Length; i++)
            {
                string t = lines[i].Trim();
                if (t.Length == 0) continue;
                if (!inArray && !arrayDone)
                {
                    if (t == "array [" || t.StartsWith("array [", StringComparison.Ordinal)) inArray = true;
                    continue;
                }
                if (inArray)
                {
                    if (t == "]" || t.StartsWith("]", StringComparison.Ordinal)) { inArray = false; arrayDone = true; continue; }
                    if (t.StartsWith("int32 ", StringComparison.Ordinal))
                    {
                        int v;
                        if (!int.TryParse(t.Substring(6).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out v)) return null;
                        values.Add(v);
                    }
                    continue;
                }
                if (t.StartsWith("int32 ", StringComparison.Ordinal))
                {
                    int rc;
                    if (!int.TryParse(t.Substring(6).Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out rc) || rc != 0) return null;
                    seenEndRc = true;
                }
            }
            if (!seenEndRc || values.Count != Candidates.Length) return null;
            var sb = new System.Text.StringBuilder(values.Count * 6);
            for (int i = 0; i < values.Count; i++) sb.Append("i ").Append(values[i].ToString(CultureInfo.InvariantCulture)).Append('\n');
            return sb.ToString();
        }

        /// <summary>One call for every candidate: each answer on its own line, in the candidates' order.</summary>
        public static string CheckCommand()
        {
            var parts = new List<string>();
            foreach (int id in Candidates) parts.Add(AvocRead + "CheckPictureModeByMode i " + id.ToString(CultureInfo.InvariantCulture) + " || echo x");
            return "{ " + string.Join("; ", parts.ToArray()) + "; }";
        }

        /// <summary>The command that sets mode or energy saving level <paramref name="id"/>, or null for any other value (nothing else reaches the shell).</summary>
        public static string SetCommand(int id)
        {
            if (IsEnergySavingValue(id))
                return Avoc + "SetEnergySaving ii 1 " + (id - EnergySavingBase).ToString(CultureInfo.InvariantCulture);
            return Array.IndexOf(Candidates, id) < 0 ? null : Avoc + "SetPictureMode ii " + id.ToString(CultureInfo.InvariantCulture) + " 1";
        }

        /// <summary>The numbers in a busctl answer ("ii 65538 0" gives 65538, 0; "i 1" gives 1); empty when it is not one.</summary>
        public static List<int> Numbers(string line)
        {
            var list = new List<int>();
            string[] f = (line ?? "").Trim().Split(' ');
            if (f.Length < 2 || f[0].Length == 0 || f[0].Trim('i') != "") return list;
            for (int i = 1; i < f.Length; i++) { int v; if (!int.TryParse(f[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out v)) return new List<int>(); list.Add(v); }
            return list;
        }

        /// <summary>The card's rows from the two reads: the offered modes, one row per name, the current one ticked.</summary>
        public static ChoiceState Build(string getAnswer, string checkAnswer)
        {
            var st = new ChoiceState();
            List<int> cur = Numbers(getAnswer);
            int current = cur.Count >= 2 && cur[1] == 0 ? cur[0] : -1;
            string[] lines = (checkAnswer ?? "").Replace("\r", "").Split('\n');
            var seen = new HashSet<string>();
            for (int i = 0, k = 0; i < lines.Length && k < Candidates.Length; i++)
            {
                if (lines[i].Trim().Length == 0) continue;
                int id = Candidates[k++];
                List<int> n = Numbers(lines[i]);
                bool offered = n.Count == 1 && n[0] == 1;
                string name = Name(id);
                if (!offered || name == null || seen.Contains(name)) { if (id == current && name != null && seen.Contains(name)) MarkActive(st, name); continue; }
                seen.Add(name);
                st.Rows.Add(new ChoiceRow { Label = name, Value = id, Active = id == current });
            }
            if (current < 0) { st.Note = "Not available"; st.Choosable = false; st.Rows.Clear(); return st; }
            if (st.Rows.Count == 0) { st.Note = "Not available"; st.Choosable = false; return st; }
            if (current == NewHome) return st;   // Samsung's Home picture: nothing ticked, any offered mode can be chosen
            if (!st.Rows.Exists(r => r.Active))
            {
                // Game, See colours, a mode this TV dims (Adaptive Picture on 2021 firmware): Samsung's own menu shows only that mode and asks
                // to turn it off first.
                st.Rows.Clear();
                st.Rows.Add(new ChoiceRow { Label = Name(current) ?? "Another mode", Value = current, Active = true });
                st.Note = "Set in Samsung's menu";   // short: it shares the header's line with the title, on a card that may be 520 px wide
                st.Choosable = false;
                return st;
            }
            return st;
        }

        private static void MarkActive(ChoiceState st, string name)
        {
            foreach (ChoiceRow r in st.Rows) if (r.Label == name) r.Active = true;
        }

        public static void AppendEnergySaving(ChoiceState st, string checkLine, string getLine)
        {
            if (st == null || !st.Choosable || st.Rows.Count == 0) return;
            List<int> chk = Numbers(checkLine);
            if (chk.Count != 1 || chk[0] != 1) return;
            List<int> cur = Numbers(getLine);
            if (cur.Count < 2 || cur[1] != 0) return;
            string label = EnergySavingName(cur[0]);
            int next = NextEnergySaving(cur[0]);
            if (label == null || next < 0) return;
            st.Rows.Add(new ChoiceRow
            {
                Label = "Energy saving",
                RightText = label,
                RightActive = cur[0] > 0,
                Value = EnergySavingBase + next,
                Active = false,
                DividerAbove = true
            });
        }
    }

    /// <summary>
    /// The Sleep timer card. Samsung's own timer: two vconf keys that its app-control-service watches, counts down and acts on (a warning
    /// a minute before, then the TV switches off). <c>savetime</c> is the index of Samsung's choice (0 off, 1 30 min, 2 60, 3 120, 4 180);
    /// <c>time_t</c> the minutes left. Set in Samsung's order: the index, then the minutes; off is index 0. Read on a Q80A (off); setting is
    /// not tried yet.
    /// </summary>
    internal static class SleepTimer
    {
        public const string IndexKey = "memory/menu/system/time/sleeptimer/savetime";
        public const string LeftKey = "db/menu/system/time/sleeptimer/time_t";
        public static readonly int[] Minutes = { 0, 30, 60, 120, 180 };

        public static string ReadCommand() { return "vconftool get " + IndexKey + "; vconftool get " + LeftKey; }

        /// <summary>The command that sets choice <paramref name="index"/> (0 off), or null outside Samsung's five.</summary>
        public static string SetCommand(int index)
        {
            if (index < 0 || index >= Minutes.Length) return null;
            string i = index.ToString(CultureInfo.InvariantCulture), m = Minutes[index].ToString(CultureInfo.InvariantCulture);
            return "vconftool set -f -t int " + IndexKey + " " + i + " && vconftool set -f -t string " + LeftKey + " " + m;
        }

        /// <summary>"memory/.../savetime, value = 2 (Int32)" gives "2".</summary>
        public static string Value(string text, string key)
        {
            foreach (string line in (text ?? "").Replace("\r", "").Split('\n'))
            {
                if (!line.StartsWith(key + ",", StringComparison.Ordinal)) continue;
                int at = line.IndexOf("value = ", StringComparison.Ordinal);
                if (at < 0) return null;
                string v = line.Substring(at + 8);
                int sp = v.LastIndexOf(" (", StringComparison.Ordinal);
                return (sp >= 0 ? v.Substring(0, sp) : v).Trim();
            }
            return null;
        }

        public static ChoiceState Build(string read)
        {
            var st = new ChoiceState();
            int index, left;
            bool known = int.TryParse(Value(read, IndexKey), NumberStyles.Integer, CultureInfo.InvariantCulture, out index) && index >= 0 && index < Minutes.Length;
            for (int i = 0; i < Minutes.Length; i++)
                st.Rows.Add(new ChoiceRow { Label = i == 0 ? "Off" : Minutes[i] + " min", Value = i, Active = known && i == index });
            if (!known) { st.Note = "Not available"; st.Choosable = false; return st; }
            if (index > 0 && int.TryParse(Value(read, LeftKey), NumberStyles.Integer, CultureInfo.InvariantCulture, out left) && left > 0)
                st.Note = "TV off in " + left + " min";
            return st;
        }
    }
}
