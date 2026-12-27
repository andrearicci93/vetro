using System;
using System.Text;

namespace Launcher.Core
{
    /// <summary>
    /// Where Samsung's HDMI-CEC service (hdmicec-service) keeps the level and mute state a receiver on HDMI last reported (its
    /// &lt;Report Audio Status&gt;): fields of its CECStateInfo singleton. Nothing on the TV shows that level (Samsung's bar for a receiver
    /// has none), so the Volume bar's Soundbar level option reads it from the service's memory. The addresses are worked out from the
    /// service's own binary at run time, never written down: it is a non-PIE ARM executable that exports its C++ names, so
    /// CECStateInfo::GetInstance() gives the singleton (a literal it loads into r0) and GetVolumeStatus() / GetMuteStatus() the offsets
    /// of the fields (the load from `this` after the lock). Seen on a 2022 Q-series, firmware T-PTMAKUC-1720.7 (2026-12-13): object
    /// 0xde9dc, level +0x58 (int, 0-100), mute +0x2a (byte). Any other shape is refused and the option leaves Vol to Samsung.
    /// </summary>
    internal static class CecStateLayout
    {
        public const string GetInstance = "_ZN12CECStateInfo11GetInstanceEv";
        public const string GetVolume = "_ZN12CECStateInfo15GetVolumeStatusEv";
        public const string GetMute = "_ZN12CECStateInfo13GetMuteStatusEv";

        /// <summary>Instructions looked at from the start of a function; the loads sit in the first dozen.</summary>
        private const int ScanBytes = 96;

        /// <summary>The addresses of the level (a 32-bit int) and of the mute flag (a byte) in the service's memory, or why there are none.</summary>
        public static bool Resolve(byte[] elf, out uint volumeAddress, out uint muteAddress, out string why)
        {
            volumeAddress = muteAddress = 0;
            Elf32 image;
            if (!Elf32.TryParse(elf, out image, out why)) return false;
            uint inst, vol, mute;
            if (!image.TryFindSymbol(GetInstance, out inst) || !image.TryFindSymbol(GetVolume, out vol) || !image.TryFindSymbol(GetMute, out mute))
            { why = "CECStateInfo is not exported"; return false; }
            uint obj;
            if (!SingletonAddress(image, inst, out obj)) { why = "GetInstance has an unknown shape"; return false; }
            int volOff, muteOff;
            if (!FieldOffset(image, vol, false, out volOff)) { why = "GetVolumeStatus has an unknown shape"; return false; }
            if (!FieldOffset(image, mute, true, out muteOff)) { why = "GetMuteStatus has an unknown shape"; return false; }
            if (!image.IsWritableData(obj) || !image.IsWritableData(obj + (uint)volOff + 3) || !image.IsWritableData(obj + (uint)muteOff))
            { why = "the singleton is not in the data segment"; return false; }
            volumeAddress = obj + (uint)volOff;
            muteAddress = obj + (uint)muteOff;
            why = null;
            return true;
        }

        /// <summary>
        /// The object GetInstance() returns: the first 16-bit `ldr r0, [pc, #imm]` of the function (both of its returns load the same
        /// literal). The guard's own movw/movt sits beside it, which is how the function was recognised by hand.
        /// </summary>
        internal static bool SingletonAddress(Elf32 image, uint function, out uint address)
        {
            address = 0;
            byte[] code;
            if (!image.TryRead(function & ~1u, ScanBytes, out code)) return false;
            for (int i = 0; i + 2 <= code.Length; )
            {
                ushort h = (ushort)(code[i] | code[i + 1] << 8);
                if (IsWide(h)) { i += 4; continue; }
                if ((h & 0xF800) == 0x4800 && ((h >> 8) & 7) == 0)       // LDR (literal), T1, Rt = r0
                {
                    uint pc = ((function & ~1u) + (uint)i + 4) & ~3u;
                    uint literal = pc + (uint)(h & 0xFF) * 4;
                    byte[] word;
                    if (!image.TryRead(literal, 4, out word)) return false;
                    address = BitConverter.ToUInt32(word, 0);
                    return address != 0;
                }
                i += 2;
            }
            return false;
        }

        /// <summary>
        /// The offset a getter reads from `this`: `this` is the register r0 was copied to (`mov rN, r0`), and the field is the first load
        /// whose base is that register: `ldr` for the level, `ldrb` for the mute flag, in the 16-bit or the 32-bit (.w) form.
        /// </summary>
        internal static bool FieldOffset(Elf32 image, uint function, bool isByte, out int offset)
        {
            offset = -1;
            byte[] code;
            if (!image.TryRead(function & ~1u, ScanBytes, out code)) return false;
            int self = 0;   // r0 until the getter copies it
            for (int i = 0; i + 2 <= code.Length; )
            {
                ushort h = (ushort)(code[i] | code[i + 1] << 8);
                if (IsWide(h))
                {
                    if (i + 4 > code.Length) return false;
                    ushort h2 = (ushort)(code[i + 2] | code[i + 3] << 8);
                    int rn = h & 0xF;
                    if (rn == self && ((!isByte && (h & 0xFFF0) == 0xF8D0) || (isByte && (h & 0xFFF0) == 0xF890)))   // LDR.W / LDRB.W (imm12), T3 / T2
                    { offset = h2 & 0xFFF; return true; }
                    i += 4;
                    continue;
                }
                if ((h & 0xFF00) == 0x4600 && ((h >> 3) & 0xF) == 0)                   // MOV Rd, r0 (T1)
                    self = (h & 7) | ((h >> 4) & 8);
                else if (((h >> 3) & 7) == self && (h & 0xF800) == (isByte ? 0x7800 : 0x6800))   // LDRB / LDR (imm5), T1
                { offset = ((h >> 6) & 0x1F) * (isByte ? 1 : 4); return true; }
                i += 2;
            }
            return false;
        }

        private static bool IsWide(ushort h) { int top = h >> 11; return top == 0x1D || top == 0x1E || top == 0x1F; }
    }

    /// <summary>
    /// What the Volume bar shows for a receiver: the level the receiver will most likely report, drawn at once, then the level it does
    /// report (it comes 200-500 ms after the key). The step is learnt from the reports: a Sonos Arc moves 2 per press over HDMI-CEC.
    /// </summary>
    internal sealed class SoundbarLevel
    {
        public const int DefaultStep = 2;
        private int _step = DefaultStep;

        /// <summary>The level per press learnt so far.</summary>
        public int Step { get { return _step; } }

        /// <summary>The level to draw at once for a press from <paramref name="from"/> (-1 Vol-, +1 Vol+).</summary>
        public int Predict(int from, int direction)
        {
            int to = from + direction * _step;
            return to < 0 ? 0 : to > 100 ? 100 : to;
        }

        /// <summary>A report after <paramref name="presses"/> presses in one direction: a plausible change becomes the step.</summary>
        public void Learn(int before, int after, int presses)
        {
            if (presses <= 0 || after <= 0 || after >= 100 || before <= 0 || before >= 100) return;   // a level held at its end says nothing
            int per = Math.Abs(after - before) / presses;
            if (per >= 1 && per <= 5 && Math.Abs(after - before) == per * presses) _step = per;
        }
    }

    /// <summary>
    /// Vol presses to a receiver over HDMI-CEC, one at a time: the next press goes only once the receiver has reported the level of the
    /// last one (or has not, after <see cref="Timeout"/>), and <see cref="Gap"/> after that report. The receiver takes quick presses, but
    /// the CEC service then misses some of its reports and keeps a level that is behind. Sonos Arc, 2026-12-13, checked against the
    /// Arc's own volume: a second press right after the first report left the service at 20 with the Arc at 18 (one run in two); 0.3 s
    /// and 0.6 s after it, eight runs out of eight agreed. Presses that come meanwhile wait, two at most (three quick taps all land; a
    /// held Vol stops soon after it is let go). The bar shows the level the presses head for, then, once none is out or waiting, the
    /// level reported.
    /// </summary>
    internal sealed class CecPresses
    {
        // No report: the press is taken as lost (or the level is at its end) and the next one goes. A report can take over 0.8 s
        // (Arc, the second of three quick presses, twice in a row).
        public const double Timeout = 1.2;
        public const double Gap = 0.35;      // after a report, before the next press
        public const int MaxWaiting = 2;
        public enum Step { Wait, Send, Done }

        private bool _out;
        private int _sentLevel, _waiting, _waitingDirection, _lastDirection, _taken, _takenSum;
        private bool _timedOut, _lastTimedOut;
        private double _sentAt, _readyAt = double.MinValue;

        /// <summary>A press is out, or waits: the bar is not final yet.</summary>
        public bool Busy { get { return _out || _waiting > 0; } }
        /// <summary>The last press ended without a report: it was lost, or the level is at its end.</summary>
        public bool Unreported { get { return _lastTimedOut; } }
        /// <summary>The direction of the press to send on <see cref="Step.Send"/>.</summary>
        public int Direction { get { return _lastDirection; } }
        /// <summary>
        /// The level per press the receiver showed, from the presses it took since the last Done (0: none, or a press timed out: its
        /// late report then lands on the next press, which would look like a step of two presses).
        /// </summary>
        public int ObservedStep { get { return !_timedOut && _taken > 0 && _takenSum % _taken == 0 ? _takenSum / _taken : 0; } }

        /// <summary>A Vol press (+1, -1) at time <paramref name="now"/>, the level read then: Send (send it now), Wait (queued) or Done (dropped).</summary>
        public Step Press(int direction, int level, double now)
        {
            if (!Busy) { _taken = 0; _takenSum = 0; _timedOut = false; }
            if (!_out && _waiting == 0 && now >= _readyAt) { Sent(direction, level, now); return Step.Send; }
            if (_waiting > 0 && direction != _waitingDirection) _waiting = 0;   // turned round: the other way's presses are let go
            if (_waiting >= MaxWaiting) return Step.Done;
            _waitingDirection = direction; _waiting++;
            return Step.Wait;
        }

        /// <summary>One reading of the level: Send (the next press goes now, see Direction), Done (draw this level) or Wait.</summary>
        public Step Observe(int level, double now)
        {
            if (_out)
            {
                if (level == _sentLevel && now - _sentAt < Timeout) return Step.Wait;
                if (level != _sentLevel) { _taken++; _takenSum += Math.Abs(level - _sentLevel); _readyAt = now + Gap; }
                else { _timedOut = true; _readyAt = now; }
                _lastTimedOut = level == _sentLevel;
                _out = false;
            }
            if (_waiting == 0) return Step.Done;
            if (now < _readyAt) return Step.Wait;
            _waiting--; Sent(_waitingDirection, level, now);
            return Step.Send;
        }

        /// <summary>Lets every press go (the level cannot be read any more).</summary>
        public void Reset() { _out = false; _waiting = 0; _readyAt = double.MinValue; }

        private void Sent(int direction, int level, double now)
        {
            _out = true; _sentLevel = level; _sentAt = now; _lastDirection = direction;
        }
    }

    /// <summary>
    /// The shell line that presses and releases a key at the HDMI-CEC service. The service wants the time of the press on CLOCK_MONOTONIC
    /// (ms), as Samsung's volume app sends it. /proc/uptime also counts the time the TV was suspended: after a standby it is far ahead,
    /// and the service then answers true and sends nothing (GQ55LS03B, firmware 1720.7, 2026-12-27).
    /// </summary>
    internal static class CecKey
    {
        public const int HoldMs = 90;   // a short press

        public static string Script(string native, long monotonicMs)
        {
            return "k() { busctl call org.tizen.tv.hdmicec /org/tizen/volumeapp/CommunicationChannel/cec org.tizen.volumeapp.DbusCommunication Send " +
                "\"a(ss)\" 4 key " + native + " type $1 device SR time $2 >/dev/null 2>&1; }; " +
                "k pressed " + Ms(monotonicMs) + "; sleep 0.09; k released " + Ms(monotonicMs + HoldMs);
        }

        private static string Ms(long ms) { return ms.ToString(System.Globalization.CultureInfo.InvariantCulture); }
    }

    /// <summary>
    /// A receiver's level changed by something other than Vetro: another device's remote over HDMI-CEC (an NVIDIA Shield's remote sends
    /// its Vol to the receiver itself), the receiver's own keys or its app. No key reaches the launcher then, and Samsung's bar is off,
    /// so nothing was drawn (Shield TV and Sonos Arc, 2026-12-14). The launcher reads the reported level a few times a second and draws
    /// the bar when it differs from the last one read; while a press of Vetro's own is out the readings are only remembered (that
    /// press draws the bar itself).
    /// </summary>
    internal sealed class ReceiverWatch
    {
        private bool _known, _muted;
        private int _level;

        /// <summary>A level has been read since the last Forget.</summary>
        public bool Known { get { return _known; } }

        /// <summary>The next reading says nothing: the level could not be read, or the sound went elsewhere meanwhile.</summary>
        public void Forget() { _known = false; }

        /// <summary>One reading; true when the bar is to be drawn for it. <paramref name="own"/>: a press sent by Vetro is on its way.</summary>
        public bool Changed(int level, bool muted, bool own)
        {
            bool changed = _known && !own && (level != _level || muted != _muted);
            _known = true; _level = level; _muted = muted;
            return changed;
        }
    }

    /// <summary>The little of a 32-bit little-endian ARM ELF executable the layout needs: its dynamic symbols and its loaded segments.</summary>
    internal sealed class Elf32
    {
        private const int PtLoad = 1, ShtDynsym = 11, PfW = 2;
        private readonly byte[] _b;
        private readonly int _phoff, _phnum, _phentsize, _shoff, _shnum, _shentsize;

        private Elf32(byte[] b, int phoff, int phnum, int phentsize, int shoff, int shnum, int shentsize)
        { _b = b; _phoff = phoff; _phnum = phnum; _phentsize = phentsize; _shoff = shoff; _shnum = shnum; _shentsize = shentsize; }

        public static bool TryParse(byte[] b, out Elf32 elf, out string why)
        {
            elf = null;
            if (b == null || b.Length < 52 || b[0] != 0x7F || b[1] != (byte)'E' || b[2] != (byte)'L' || b[3] != (byte)'F') { why = "not an ELF file"; return false; }
            if (b[4] != 1 || b[5] != 1) { why = "not a 32-bit little-endian ELF"; return false; }
            // Only a fixed-address executable: in a PIE the addresses would move with every start of the service.
            if (U16(b, 16) != 2) { why = "not a fixed-address executable"; return false; }
            if (U16(b, 18) != 40) { why = "not an ARM executable"; return false; }
            int phoff = (int)U32(b, 28), shoff = (int)U32(b, 32);
            int phentsize = U16(b, 42), phnum = U16(b, 44), shentsize = U16(b, 46), shnum = U16(b, 48);
            if (phentsize < 32 || shentsize < 40 || phoff <= 0 || shoff <= 0 || (long)phoff + (long)phnum * phentsize > b.Length || (long)shoff + (long)shnum * shentsize > b.Length)
            { why = "truncated ELF headers"; return false; }
            elf = new Elf32(b, phoff, phnum, phentsize, shoff, shnum, shentsize);
            why = null;
            return true;
        }

        public bool TryFindSymbol(string name, out uint value)
        {
            value = 0;
            byte[] want = Encoding.ASCII.GetBytes(name);
            for (int s = 0; s < _shnum; s++)
            {
                int sh = _shoff + s * _shentsize;
                if (U32(_b, sh + 4) != ShtDynsym) continue;
                long off = U32(_b, sh + 16), size = U32(_b, sh + 20), entsize = U32(_b, sh + 36);
                uint link = U32(_b, sh + 24);
                if (entsize < 16 || link >= _shnum || off + size > _b.Length) return false;
                int strSh = _shoff + (int)link * _shentsize;
                long strOff = U32(_b, strSh + 16), strSize = U32(_b, strSh + 20);
                if (strOff + strSize > _b.Length) return false;
                for (long e = off; e + 16 <= off + size; e += entsize)
                {
                    long n = U32(_b, (int)e);
                    if (n == 0 || n + want.Length >= strSize) continue;
                    if (!NameAt(strOff + n, want)) continue;
                    value = U32(_b, (int)e + 4);
                    return value != 0;
                }
            }
            return false;
        }

        /// <summary><paramref name="count"/> bytes at a virtual address, from the loaded segment that holds them in the file.</summary>
        public bool TryRead(uint address, int count, out byte[] bytes)
        {
            bytes = null;
            for (int p = 0; p < _phnum; p++)
            {
                int ph = _phoff + p * _phentsize;
                if (U32(_b, ph) != PtLoad) continue;
                uint fileOff = U32(_b, ph + 4), vaddr = U32(_b, ph + 8), filesz = U32(_b, ph + 16);
                if (address < vaddr || (ulong)address + (ulong)count > (ulong)vaddr + filesz) continue;
                long at = (long)fileOff + (address - vaddr);
                if (at + count > _b.Length) return false;
                bytes = new byte[count];
                Array.Copy(_b, at, bytes, 0, count);
                return true;
            }
            return false;
        }

        /// <summary>True when the address lies in a writable loaded segment (data or bss), where a live singleton is.</summary>
        public bool IsWritableData(uint address)
        {
            for (int p = 0; p < _phnum; p++)
            {
                int ph = _phoff + p * _phentsize;
                if (U32(_b, ph) != PtLoad || (U32(_b, ph + 24) & PfW) == 0) continue;
                uint vaddr = U32(_b, ph + 8), memsz = U32(_b, ph + 20);
                if (address >= vaddr && (ulong)address < (ulong)vaddr + memsz) return true;
            }
            return false;
        }

        private bool NameAt(long at, byte[] want)
        {
            for (int i = 0; i < want.Length; i++) if (_b[at + i] != want[i]) return false;
            return _b[at + want.Length] == 0;
        }

        private static ushort U16(byte[] b, int at) { return (ushort)(b[at] | b[at + 1] << 8); }
        private static uint U32(byte[] b, int at) { return (uint)(b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24); }
    }
}
