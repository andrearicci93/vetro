using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

namespace Launcher.Core
{
    /// <summary>
    /// The language of the texts on the TV screen (#409). The texts stay in the code in English, and the English text is the key: a language is
    /// the file res/lang-xx.tsv, one "English, tab, translation" a line. A text the file does not have, or a language without a file, shows
    /// in English. The tuner has the same class and its own file (tuner/src/Core/Lang.cs).
    /// </summary>
    internal static class Lang
    {
        private static Dictionary<string, string> _texts = new Dictionary<string, string>(StringComparer.Ordinal);
        private static DateTimeFormatInfo _dates = DateTimeFormatInfo.InvariantInfo;

        /// <summary>The language in use, "en" without a translation.</summary>
        public static string Code { get; private set; } = "en";

        /// <summary>Two lower-case letters of "cs", "cs_CZ.UTF-8" or "cs-CZ"; null for anything else (it becomes part of a file name).</summary>
        public static string CleanCode(string s)
        {
            if (s == null || s.Length < 2 || (s.Length > 2 && s[2] != '_' && s[2] != '-' && s[2] != '.')) return null;
            for (int i = 0; i < 2; i++) if (s[i] < 'a' || s[i] > 'z') return null;
            return s.Substring(0, 2);
        }

        /// <summary>Reads the language's file from <paramref name="res"/>. Call it before anything is drawn: texts already on screen do not change.</summary>
        public static void Load(string res, string code, Action<string> log)
        {
            code = CleanCode(code);
            if (code == null || code == "en") return;
            string file = Path.Combine(res, "lang-" + code + ".tsv");
            try
            {
                if (!File.Exists(file)) { log("language: no texts for " + code + ", English"); return; }
                Use(code, File.ReadAllLines(file));
                log("language: " + code + ", " + _texts.Count + " texts");
            }
            catch (Exception ex) { Use("en", new string[0]); log("language: " + ex.Message); }
        }

        /// <summary>Takes the lines of a language file; empty lines, comments (#) and lines without a translation are left out.</summary>
        public static void Use(string code, string[] lines)
        {
            var texts = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (string raw in lines)
            {
                string line = raw.TrimEnd('\r');
                int tab = line.IndexOf('\t');
                if (tab <= 0 || line[0] == '#' || tab == line.Length - 1) continue;
                texts[line.Substring(0, tab)] = line.Substring(tab + 1);
            }
            _texts = texts; Code = code;
            // The runtime has no cultures of its own (InvariantGlobalization), so the names of days and months are texts too.
            var d = (DateTimeFormatInfo)DateTimeFormatInfo.InvariantInfo.Clone();
            d.DayNames = Array.ConvertAll(d.DayNames, T);
            d.AbbreviatedDayNames = Array.ConvertAll(d.AbbreviatedDayNames, T);
            d.MonthNames = Array.ConvertAll(d.MonthNames, T);
            d.MonthGenitiveNames = d.MonthNames;
            _dates = d;
        }

        /// <summary>The text in the language in use, or the English one.</summary>
        public static string T(string english)
        {
            string s;
            return english != null && _texts.TryGetValue(english, out s) ? s : english;
        }

        /// <summary>A text with values in it: "TV off in {0} min". A translation with a broken placeholder shows the English text.</summary>
        public static string F(string english, params object[] values)
        {
            try { return string.Format(CultureInfo.InvariantCulture, T(english), values); }
            catch (FormatException) { return string.Format(CultureInfo.InvariantCulture, english, values); }
        }

        /// <summary>A date in the format <paramref name="format"/>, which is a text as well: other languages order it their own way ("d. MMMM").</summary>
        public static string Date(DateTimeOffset t, string format) { return t.ToString(T(format), _dates); }
    }
}
