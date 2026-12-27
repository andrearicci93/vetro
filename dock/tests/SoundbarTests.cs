using System;
using Launcher.Core;

namespace Launcher.Tests
{
    /// <summary>
    /// Soundbar level: where the HDMI-CEC service keeps a receiver's level (worked out from a small ELF built here in the shape of
    /// hdmicec-service's getters), the level drawn before the receiver answers, and which outputs it is for.
    /// </summary>
    internal static class SoundbarTests
    {
        private const uint Text = 0x10000, Data = 0x20000, Object = 0x20010;
        private const uint GetInstanceAt = 0x10100, GetVolumeAt = 0x10200, GetMuteAt = 0x10300;

        public static void Run()
        {
            T.Run("soundbar: the level and mute addresses come from the CEC service's own getters", () =>
            {
                uint vol, mute; string why;
                T.True(CecStateLayout.Resolve(Image(), out vol, out mute, out why), "a service in the known shape is accepted (" + why + ")");
                T.Eq(vol, Object + 0x58u, "level: the singleton GetInstance loads, plus the ldr offset of GetVolumeStatus");
                T.Eq(mute, Object + 0x2Au, "mute: plus the ldrb.w offset of GetMuteStatus");
            });

            T.Run("soundbar: any other shape is refused, so Vol goes to Samsung", () =>
            {
                uint vol, mute; string why;
                byte[] pie = Image(); pie[16] = 3;
                T.True(!CecStateLayout.Resolve(pie, out vol, out mute, out why) && why.Contains("fixed-address"), "a position-independent service (its addresses move)");
                T.True(!CecStateLayout.Resolve(Image(muteName: "_ZN12CECStateInfo13GetMuteStateEv"), out vol, out mute, out why) && why.Contains("not exported"), "a renamed getter");
                T.True(!CecStateLayout.Resolve(Image(objectAt: Text + 0x40), out vol, out mute, out why) && why.Contains("data segment"), "a singleton outside the data segment");
                T.True(!CecStateLayout.Resolve(Image(volumeLoad: 0x681B), out vol, out mute, out why) && why.Contains("GetVolumeStatus"), "a getter that never loads from this");
                T.True(!CecStateLayout.Resolve(new byte[16], out vol, out mute, out why), "not an ELF file");
                T.True(!CecStateLayout.Resolve(null, out vol, out mute, out why), "nothing read");
            });

            T.Run("soundbar: the level drawn at once, and the step learnt from the receiver", () =>
            {
                var m = new SoundbarLevel();
                T.Eq(m.Predict(14, 1), 16, "Vol+ from 14 draws 16 (a Sonos Arc moves 2 per press)");
                T.Eq(m.Predict(1, -1), 0, "never below 0");
                T.Eq(m.Predict(99, 1), 100, "never above 100");
                m.Learn(20, 23, 3);
                T.Eq(m.Step, 1, "three presses, three levels: the step is 1");
                m.Learn(100, 100, 1); m.Learn(0, 0, 2); m.Learn(40, 40, 1);
                T.Eq(m.Step, 1, "a level held at its end, or no change, says nothing");
                m.Learn(30, 37, 3);
                T.Eq(m.Step, 1, "a change that is not a whole step per press is not learnt");
                m.Learn(30, 50, 1);
                T.Eq(m.Step, 1, "an implausible jump (20 in one press) is not learnt");
            });

            T.Run("soundbar: quick presses go one at a time, each a moment after the receiver's report", () =>
            {
                var p = new CecPresses(); var S = CecPresses.Step.Send; var W = CecPresses.Step.Wait; var D = CecPresses.Step.Done;
                double g = CecPresses.Gap;
                // 14, three quick Vol+: the first goes, two wait.
                T.Eq(p.Press(1, 14, 0.00), S, "the first press goes at once");
                T.Eq(p.Press(1, 14, 0.10), W, "the second waits for the first's report");
                T.Eq(p.Press(1, 14, 0.20), W, "the third waits too");
                T.Eq(p.Press(1, 14, 0.25), D, "a fourth is let go: two wait at most");
                T.Eq(p.Observe(14, 0.30), W, "no report yet: nothing else goes");
                T.Eq(p.Observe(16, 0.40), W, "16 reported: the second waits a moment more (the service misses a report that follows at once)");
                T.Eq(p.Observe(16, 0.40 + g - 0.01), W, "not yet");
                T.Eq(p.Observe(16, 0.40 + g), S, "now the second goes");
                T.Eq(p.Observe(18, 1.00), W, "18");
                T.Eq(p.Observe(18, 1.00 + g), S, "the third goes");
                T.True(p.Busy, "not final while a press is out");
                T.Eq(p.Observe(20, 1.60), D, "20: none left, the bar draws 20");
                T.True(!p.Busy, "final");
                T.Eq(p.ObservedStep, 2, "the receiver moved 2 per press");
                T.Eq(p.Press(1, 20, 1.70), W, "a tap just after the last report waits its moment too");
                T.Eq(p.Observe(20, 1.60 + g), S, "and then goes");
            });

            T.Run("soundbar: a press without a report, and turning round", () =>
            {
                var p = new CecPresses(); var S = CecPresses.Step.Send; var W = CecPresses.Step.Wait; var D = CecPresses.Step.Done;
                double g = CecPresses.Gap, t = CecPresses.Timeout;
                p.Press(1, 100, 0.0);
                T.Eq(p.Observe(100, t - 0.01), W, "no report yet");
                T.Eq(p.Observe(100, t + 0.01), D, "no report in time (its end of the range): final as it is");
                T.Eq(p.ObservedStep, 0, "nothing learnt from it");
                T.True(p.Unreported, "and the log says there was no report");

                // A slow report: the second press times out and the third goes; both land in one report. No step is learnt from it.
                p.Press(1, 18, 2.0); p.Press(1, 18, 2.1); p.Press(1, 18, 2.2);
                T.Eq(p.Observe(20, 2.4), W, "20");
                T.Eq(p.Observe(20, 2.4 + g), S, "the second goes");
                T.Eq(p.Observe(20, 2.4 + g + t + 0.01), S, "its report is late: the third goes anyway");
                T.Eq(p.Observe(24, 5.0), D, "24: both landed");
                T.True(!p.Unreported, "the last press was reported");
                T.Eq(p.ObservedStep, 0, "+2 then +4 says nothing about the step (it would read 3)");

                p.Press(1, 20, 8.0); p.Press(1, 20, 8.1); p.Press(-1, 20, 8.2);
                T.Eq(p.Observe(22, 8.4), W, "the Vol+ out reports; the waiting Vol+ was let go for the Vol-");
                T.Eq(p.Observe(22, 8.4 + g), S, "the Vol- goes");
                T.Eq(p.Direction, -1, "it is a Vol-");
                T.Eq(p.Observe(20, 9.2), D, "back to 20");

                p.Press(1, 30, 12.0); p.Press(1, 30, 12.1); p.Reset();
                T.True(!p.Busy, "Reset lets every press go");
            });

            T.Run("soundbar: the key carries the caller's monotonic time, not the TV's uptime", () =>
            {
                string s = CecKey.Script("XF86AudioRaiseVolume", 8700123);
                T.True(s.Contains("key XF86AudioRaiseVolume type $1 device SR time $2"), "the key, its state and its time");
                T.True(s.Contains("k pressed 8700123; sleep 0.09; k released 8700213"), "the release is 90 ms after the press");
                T.True(!s.Contains("uptime"), "/proc/uptime counts standby, the CEC service does not");
            });

            T.Run("soundbar: a level changed by another remote draws the bar, Vetro's own presses do not draw it twice", () =>
            {
                var w = new ReceiverWatch();
                T.True(!w.Changed(14, false, false), "the first reading only sets the level known");
                T.True(!w.Changed(14, false, false), "the same level: nothing");
                T.True(w.Changed(16, false, false), "the Shield's remote: 14 to 16");
                T.True(!w.Changed(16, false, false), "drawn once");
                T.True(w.Changed(16, true, false), "muted from elsewhere");
                T.True(!w.Changed(18, false, true), "a press of Vetro's is out: it draws the bar itself");
                T.True(!w.Changed(18, false, false), "and its report is not taken for another remote's");
                w.Forget();
                T.True(!w.Changed(30, false, false), "after a gap in the readings the level is only learnt again");
            });

            T.Run("soundbar: only a receiver on HDMI is driven over HDMI-CEC", () =>
            {
                foreach (int s in new[] { 2, 8, 12, 17 }) T.True(OutputPickerModel.ReceiverOnHdmi(s), "receiver output " + s);
                foreach (int s in new[] { -1, 0, 1, 4, 5, 6, 9, 11, 18 }) T.True(!OutputPickerModel.ReceiverOnHdmi(s), "not a receiver on HDMI: " + s);
            });
        }

        /// <summary>
        /// A 32-bit ARM executable: a text segment holding the three getters, a writable data segment (bss) for the singleton, and the
        /// dynamic symbols naming them (Thumb functions, so the symbol values are odd).
        /// </summary>
        private static byte[] Image(string muteName = CecStateLayout.GetMute, uint objectAt = Object, ushort volumeLoad = 0x6DA4)
        {
            var b = new byte[0x700];
            // ELF header
            b[0] = 0x7F; b[1] = (byte)'E'; b[2] = (byte)'L'; b[3] = (byte)'F'; b[4] = 1; b[5] = 1; b[6] = 1;
            U16(b, 16, 2); U16(b, 18, 40); U32(b, 20, 1); U32(b, 28, 52); U32(b, 32, 0x600);
            U16(b, 40, 52); U16(b, 42, 32); U16(b, 44, 2); U16(b, 46, 40); U16(b, 48, 3);
            // Program headers: text (file 0..0x400 at 0x10000, R X), data (bss only at 0x20000, R W)
            Ph(b, 52, 0, Text, 0x400, 0x400, 5);
            Ph(b, 84, 0, Data, 0, 0x1000, 6);
            // GetInstance: push {r4, lr}; movw r4, #... (wide, skipped); nop; ldr r0, [pc, #4] -> literal at 0x10110
            Code(b, GetInstanceAt, 0xB510, 0xF240, 0x0400, 0xBF00, 0x4801, 0xBD10);
            U32(b, (int)(0x10110 - Text), objectAt);
            // GetVolumeStatus: push; mov r4, r0; add.w r1, r4, #0xf0 (wide); ldr r3, [r3] (another base); ldr r4, [r4, #0x58]
            Code(b, GetVolumeAt, 0xB510, 0x4604, 0xF504, 0x7170, 0x681B, volumeLoad, 0xBD10);
            // GetMuteStatus: push; mov r4, r0; ldrb.w r4, [r4, #0x2a]
            Code(b, GetMuteAt, 0xB510, 0x4604, 0xF894, 0x402A, 0xBD10);
            // .dynstr at 0x400, .dynsym at 0x500
            string[] names = { CecStateLayout.GetInstance, CecStateLayout.GetVolume, muteName };
            uint[] values = { GetInstanceAt | 1, GetVolumeAt | 1, GetMuteAt | 1 };
            int str = 1, sym = 0x500 + 16;   // entry 0 of both tables is empty
            for (int i = 0; i < names.Length; i++)
            {
                byte[] n = System.Text.Encoding.ASCII.GetBytes(names[i]);
                Array.Copy(n, 0, b, 0x400 + str, n.Length);
                U32(b, sym, (uint)str); U32(b, sym + 4, values[i]); U32(b, sym + 8, 16); b[sym + 12] = 0x12;
                str += n.Length + 1; sym += 16;
            }
            // Section headers: null, .dynsym (type 11, link 2), .dynstr (type 3)
            Sh(b, 0x600 + 40, 11, 0x500, (uint)(sym - 0x500), 2, 16);
            Sh(b, 0x600 + 80, 3, 0x400, (uint)str, 0, 0);
            return b;
        }

        private static void Code(byte[] b, uint at, params ushort[] halfwords)
        {
            int o = (int)(at - Text);
            foreach (ushort h in halfwords) { U16(b, o, h); o += 2; }
        }
        private static void Ph(byte[] b, int at, uint off, uint vaddr, uint filesz, uint memsz, uint flags)
        { U32(b, at, 1); U32(b, at + 4, off); U32(b, at + 8, vaddr); U32(b, at + 12, vaddr); U32(b, at + 16, filesz); U32(b, at + 20, memsz); U32(b, at + 24, flags); U32(b, at + 28, 0x1000); }
        private static void Sh(byte[] b, int at, uint type, uint off, uint size, uint link, uint entsize)
        { U32(b, at + 4, type); U32(b, at + 16, off); U32(b, at + 20, size); U32(b, at + 24, link); U32(b, at + 36, entsize); }
        private static void U16(byte[] b, int at, ushort v) { b[at] = (byte)v; b[at + 1] = (byte)(v >> 8); }
        private static void U32(byte[] b, int at, uint v) { b[at] = (byte)v; b[at + 1] = (byte)(v >> 8); b[at + 2] = (byte)(v >> 16); b[at + 3] = (byte)(v >> 24); }
    }
}
