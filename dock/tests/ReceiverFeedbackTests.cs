using System;
using Launcher.Core;

namespace Launcher.Tests
{
    /// <summary>Pure checks of <see cref="ReceiverFeedback"/>: which snapshots give a level and mute, and which are unknown.</summary>
    internal static class ReceiverFeedbackTests
    {
        private static ReceiverFeedback.LocalRead Local(int speaker = 2, int support = 15, int level = 16, int mute = 0)
        {
            return new ReceiverFeedback.LocalRead
            {
                SpeakerOk = true, Speaker = speaker,
                SupportOk = true, Support = support,
                LevelOk = true, Level = level,
                MuteOk = true, Mute = mute,
            };
        }

        private static string Bus(int level, int mute) { return "i " + level + "\ni " + mute + "\n"; }

        private static ReceiverFeedback Snap(ReceiverFeedback.LocalRead r, string bus) { return ReceiverFeedback.FromSnapshot(r, bus, r); }

        private static void Rejected(ReceiverFeedback.LocalRead r, string bus, string what) { T.True(Snap(r, bus) == null, what); }

        public static void Run()
        {
            // Agreeing snapshots, including a real zero.
            ReceiverFeedback f = Snap(Local(level: 16), Bus(16, 0));
            T.True(f != null && f.Level == 16 && !f.Muted, "level 16 unmuted is accepted");
            f = Snap(Local(level: 0), Bus(0, 0));
            T.True(f != null && f.Level == 0 && !f.Muted, "a real zero is a level, not unknown");
            f = Snap(Local(level: 0, mute: 1), Bus(0, 1));
            T.True(f != null && f.Level == 0 && f.Muted, "zero and muted");
            f = Snap(Local(level: 100, mute: 1), Bus(100, 1));
            T.True(f != null && f.Level == 100 && f.Muted, "full level muted");
            f = Snap(Local(support: 5), Bus(16, 0));
            T.True(f != null, "a mask with only the two read bits is enough");
            f = Snap(Local(level: 7), "i 7\r\ni 0\r\n");
            T.True(f != null && f.Level == 7, "CRLF answers are read");

            // Unknown local reads.
            var r = Local(); r.SpeakerOk = false; Rejected(r, Bus(16, 0), "speaker selection unread");
            r = Local(); r.SupportOk = false; Rejected(r, Bus(16, 0), "support mask unread");
            r = Local(); r.LevelOk = false; Rejected(r, Bus(16, 0), "level key unread");
            r = Local(); r.MuteOk = false; Rejected(r, Bus(16, 0), "mute key unread");
            Rejected(default(ReceiverFeedback.LocalRead), Bus(0, 0), "an empty snapshot is not a zero");

            // Only the plain receiver output.
            foreach (int sp in new[] { -1, 0, 1, 3, 4, 5, 6, 8, 12, 17, 0x102 })
                Rejected(Local(speaker: sp), Bus(16, 0), "speaker " + sp + " is not the receiver");

            // Support mask.
            foreach (int m in new[] { 0, 1, 4, 2, 8, 10, 12, -1, -16, int.MinValue })
                Rejected(Local(support: m), Bus(16, 0), "support mask " + m);

            // Out of range values, local and on the bus.
            Rejected(Local(level: -1), Bus(-1, 0), "negative level");
            Rejected(Local(level: 101), Bus(101, 0), "level above 100");
            Rejected(Local(mute: 2), Bus(16, 2), "mute 2");
            Rejected(Local(mute: -1), Bus(16, -1), "negative mute");
            Rejected(Local(level: 16, mute: 1), "i -1\ni 1\n", "a negative bus level while muted");

            // Unknown or malformed bus answers.
            foreach (string bus in new[] { null, "", "\n", "x\nx\n", "x\ni 0\n", "i 16\nx\n", "i 16\n", "i 16\ni 0\ni 0\n",
                                           "u 16\ni 0\n", "i 16\nb false\n", "b true\ni 0\n", "ii 16 0\n", "ii 16 0\ni 0\n",
                                           "i 16 0\ni 0\n", "i\ni 0\n", "i sixteen\ni 0\n", "i 16.0\ni 0\n", "i 0x10\ni 0\n",
                                           "s \"16\"\ni 0\n", "i 99999999999\ni 0\n", "16\n0\n" })
                Rejected(Local(level: 16), bus, "bus answer [" + (bus ?? "null").Replace("\n", "|") + "]");

            // Mismatched and mixed snapshots: the receiver and the settings keys must agree.
            Rejected(Local(level: 16), Bus(17, 0), "level mismatch");
            Rejected(Local(level: 0), Bus(16, 0), "stale zero in the key");
            Rejected(Local(level: 16, mute: 1), Bus(16, 0), "key muted, receiver not");
            Rejected(Local(level: 16, mute: 0), Bus(16, 1), "receiver muted, key not");
            Rejected(Local(level: 16, mute: 1), Bus(20, 0), "both disagree");
            Rejected(Local(level: 16), "i 0\ni 16\n", "answers in the wrong order");

            // Changes across the query.
            T.True(ReceiverFeedback.FromSnapshot(Local(level: 16), Bus(16, 0), Local(level: 17)) == null, "level changed during the query");
            T.True(ReceiverFeedback.FromSnapshot(Local(level: 16), Bus(17, 0), Local(level: 17)) == null, "level changed, bus saw the new one");
            T.True(ReceiverFeedback.FromSnapshot(Local(mute: 0), Bus(16, 0), Local(mute: 1)) == null, "mute changed during the query");
            T.True(ReceiverFeedback.FromSnapshot(Local(), Bus(16, 0), Local(speaker: 0)) == null, "output left the receiver");
            T.True(ReceiverFeedback.FromSnapshot(Local(speaker: 0), Bus(16, 0), Local()) == null, "output became the receiver");
            T.True(ReceiverFeedback.FromSnapshot(Local(support: 15), Bus(16, 0), Local(support: 5)) == null, "support mask changed");
            var after = Local(); after.LevelOk = false;
            T.True(ReceiverFeedback.FromSnapshot(Local(), Bus(16, 0), after) == null, "level unread after the query");

            // The pure helpers.
            int v;
            T.True(ReceiverFeedback.TryParseBusInt("i 16", out v) && v == 16, "parse i 16");
            T.True(ReceiverFeedback.TryParseBusInt("  i 0 \r", out v) && v == 0, "parse padded i 0");
            T.True(ReceiverFeedback.TryParseBusInt("i -1", out v) && v == -1, "parse keeps a negative for the range check");
            T.True(!ReceiverFeedback.TryParseBusInt("i  16", out v), "double space is not the busctl format");
            T.True(ReceiverFeedback.SupportReadable(5) && ReceiverFeedback.SupportReadable(15) && !ReceiverFeedback.SupportReadable(3), "support bits");
            T.True(Local().Usable() && !Local(speaker: 0).Usable(), "Usable gates on the receiver output");
            T.True(ReceiverFeedback.BusCommand.IndexOf("--timeout=", StringComparison.Ordinal) > 0, "bus calls are bounded");
            T.True(ReceiverFeedback.BusCommand.IndexOf("Set", StringComparison.Ordinal) < 0, "bus command is read-only");
        }
    }
}
