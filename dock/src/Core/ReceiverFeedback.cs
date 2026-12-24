using System;
using System.Globalization;

namespace Launcher.Core
{
    /// <summary>
    /// One read of the volume and mute of an HDMI receiver (ARC/eARC soundbar), as the dock pill may show it. Built only by
    /// <see cref="FromSnapshot"/>, which turns down every read it cannot trust: a null result means "unknown", and the caller
    /// shows nothing rather than a guess. Read-only: nothing here sets the receiver.
    /// </summary>
    public sealed class ReceiverFeedback
    {
        /// <summary>The sound output value for a receiver (ARC/eARC); any other output has no receiver feedback.</summary>
        public const int SpeakerReceiver = 2;
        /// <summary>Bits of the support mask: the level can be read, the mute can be read.</summary>
        public const int SupportGetLevel = 1, SupportGetMute = 4;
        public const int MaxLevel = 100;

        public const string SupportKey = "memory/menu/network/screenmirroring/volume_support_hdmi";
        public const string LevelKey = "memory/menu/network/screenmirroring/get_volume_level_hdmi";
        public const string MuteKey = "memory/menu/network/screenmirroring/get_volume_mute_hdmi";

        private const string Busctl = "busctl --timeout=2 call org.tizen.tv.hdmicec /org/tizen/tv/hdmicec org.tizen.tv.HdmiCec ";

        /// <summary>
        /// The fixed cross-check command: the receiver level, then its mute, one answer line each ("x" for a call that failed),
        /// each call bounded at 2 s. Nothing variable is ever added to it.
        /// </summary>
        public const string BusCommand = "{ " + Busctl + "GetReceiverVolume || echo x; " + Busctl + "IsReceiverMute || echo x; }";

        public int Level { get; }
        public bool Muted { get; }

        private ReceiverFeedback(int level, bool muted) { Level = level; Muted = muted; }

        public enum DisplayBlock { None, Accessibility, BannersDisabled, Unknown }

        /// <summary>The local reads taken on one side of the bus query: sound output, then the three settings keys.</summary>
        public struct LocalRead
        {
            public DisplayBlock Block;
            public bool SpeakerOk; public int Speaker;
            public bool SupportOk; public int Support;
            public bool LevelOk; public int Level;
            public bool MuteOk; public int Mute;

            /// <summary>True when this read alone describes a receiver whose level and mute can be read (cheap gate before the bus query).</summary>
            public bool Usable() { return UnavailableReason() == null; }

            public string UnavailableReason()
            {
                if (Block == DisplayBlock.Accessibility) return "accessibility on";
                if (Block == DisplayBlock.BannersDisabled) return "Samsung banners disabled";
                if (Block != DisplayBlock.None) return "display status unreadable";
                if (!SpeakerOk) return "output unreadable";
                if (Speaker != SpeakerReceiver) return "output changed";
                if (!SupportOk) return "support unreadable";
                if (!SupportReadable(Support)) return "level or mute unsupported";
                if (!LevelOk || !LevelValid(Level)) return "level unavailable";
                if (!MuteOk || !MuteValid(Mute)) return "mute unavailable";
                return null;
            }

            public bool SameAs(LocalRead o)
            {
                return Block == o.Block && SpeakerOk == o.SpeakerOk && Speaker == o.Speaker && SupportOk == o.SupportOk && Support == o.Support
                    && LevelOk == o.LevelOk && Level == o.Level && MuteOk == o.MuteOk && Mute == o.Mute;
            }
        }

        public static bool SupportReadable(int mask)
        {
            const int need = SupportGetLevel | SupportGetMute;
            return mask >= 0 && (mask & need) == need;
        }

        public static bool LevelValid(int level) { return level >= 0 && level <= MaxLevel; }
        public static bool MuteValid(int mute) { return mute == 0 || mute == 1; }

        /// <summary>
        /// The single int of a busctl reply with signature "i" ("i 16"), or false for anything else: an empty or failed
        /// answer, another signature ("u 16", "b true", "ii 16 0"), extra values, or a value that is not a number.
        /// </summary>
        public static bool TryParseBusInt(string line, out int value)
        {
            value = 0;
            if (line == null) return false;
            string[] f = line.Trim().Split(' ');
            if (f.Length != 2 || f[0] != "i") return false;
            return int.TryParse(f[1], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out value);
        }

        /// <summary>Splits <see cref="BusCommand"/>'s output into its two answer lines; false unless there are exactly two.</summary>
        public static bool TrySplitBusAnswer(string output, out string levelLine, out string muteLine)
        {
            levelLine = muteLine = null;
            if (output == null) return false;
            string[] lines = output.Replace("\r", "").Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries);
            int n = 0;
            for (int i = 0; i < lines.Length; i++)
            {
                if (lines[i].Trim().Length == 0) continue;
                if (n == 0) levelLine = lines[i]; else if (n == 1) muteLine = lines[i];
                n++;
            }
            return n == 2;
        }

        /// <summary>
        /// The feedback from one snapshot: local reads before, the bus answer, local reads after. Null unless the output is the
        /// receiver both times, both read bits are set, level and mute are in range, nothing changed across the query, and the
        /// receiver's own answers (signature "i", nonnegative) equal the settings keys.
        /// </summary>
        public static ReceiverFeedback FromSnapshot(LocalRead before, string busOutput, LocalRead after)
        {
            if (!before.Usable() || !after.Usable() || !before.SameAs(after)) return null;
            string levelLine, muteLine;
            if (!TrySplitBusAnswer(busOutput, out levelLine, out muteLine)) return null;
            int busLevel, busMute;
            if (!TryParseBusInt(levelLine, out busLevel) || !TryParseBusInt(muteLine, out busMute)) return null;
            if (!LevelValid(busLevel) || !MuteValid(busMute)) return null;
            if (busLevel != before.Level || busMute != before.Mute) return null;
            return new ReceiverFeedback(before.Level, before.Mute == 1);
        }
    }
}
