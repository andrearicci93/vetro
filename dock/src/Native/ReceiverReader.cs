using System;
using Launcher.Core;

namespace Launcher.Native
{
    /// <summary>
    /// Reads the HDMI receiver's volume and mute for the dock pill. Blocking (two bounded busctl calls at most): call it off the
    /// main loop. Read-only, no state, no polling: each call is one snapshot, checked by <see cref="ReceiverFeedback.FromSnapshot"/>.
    /// </summary>
    internal static class ReceiverReader
    {
        /// <summary>The receiver's level and mute, or null when the output is not a receiver or any read is unknown or disagrees.</summary>
        public static ReceiverFeedback Read()
        {
            try
            {
                ReceiverFeedback.LocalRead before = ReadLocal();
                if (!before.Usable()) return null;
                string bus = Shell.Read(ReceiverFeedback.BusCommand);
                ReceiverFeedback.LocalRead after = ReadLocal();
                return ReceiverFeedback.FromSnapshot(before, bus, after);
            }
            catch (Exception) { return null; }
        }

        public static ReceiverFeedback.LocalRead ReadLocal()
        {
            var r = new ReceiverFeedback.LocalRead();
            r.SpeakerOk = Sound.TryGetSpeakerSelection(out r.Speaker);
            r.SupportOk = GetInt(ReceiverFeedback.SupportKey, out r.Support);
            r.LevelOk = GetInt(ReceiverFeedback.LevelKey, out r.Level);
            r.MuteOk = GetInt(ReceiverFeedback.MuteKey, out r.Mute);
            return r;
        }

        private static bool GetInt(string key, out int value)
        {
            value = -1;
            try { return Efl.vconf_get_int(key, out value) == 0; }
            catch (Exception) { value = -1; return false; }
        }
    }
}
