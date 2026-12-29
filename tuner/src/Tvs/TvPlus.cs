using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Tuner.Core;

namespace Tuner.Tvs
{
    /// <summary>
    /// Samsung TV Plus (IP) channels: tvs-daemon has no programme tables for them, so <c>IServiceGuide.GetProgramList</c> answers with an
    /// empty reply. Their schedule comes from Samsung's TV Plus service instead, which the TV's slive provider daemon
    /// (<c>slive-provider-daemon</c>) serves to Samsung's own live TV app.
    ///
    /// This is the managed side of <c>libslive-dbus-proxy.so</c>'s C entry points: <c>Call(method, requestJson)</c> sends one request
    /// over D-Bus and returns a pointer to <c>{ char *data; unsigned int len; bool ok; }</c> (released with <c>DisposeCallResult</c>).
    /// The request and reply format live in <see cref="TvPlusReply"/>. The channel's tvs service id (what the channel list reads as
    /// <c>Channel.Id</c>) is the TV Plus <c>TCServiceId</c>. Nothing here uses libslive-provider's C++ classes.
    /// </summary>
    internal static class TvPlus
    {
        private const string Library = "libslive-dbus-proxy.so.0";
        private const string Method = "GetProgramList";

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr Call(string method, string request);

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)]
        private static extern void DisposeCallResult(IntPtr result);

        /// <summary>The struct Call returns: the reply text, its length (without the terminator) and whether the call succeeded.</summary>
        [StructLayout(LayoutKind.Sequential)]
        private struct CallResult
        {
            public IntPtr Data;
            public uint Len;
            [MarshalAs(UnmanagedType.I1)] public bool Ok;
        }

        /// <summary>Sends GetProgramList and parses the reply. False when the daemon refused the call or the reply is not the expected JSON.</summary>
        public static bool ReadSchedule(ulong serviceId, long start, long seconds, bool keepDescription, out List<GuideEvent> events)
        {
            events = new List<GuideEvent>();
            string reply = null;
            bool ok = false;
            IntPtr p = Call(Method, TvPlusReply.Request(serviceId, start, seconds));
            if (p != IntPtr.Zero)
            {
                try
                {
                    var r = (CallResult)Marshal.PtrToStructure(p, typeof(CallResult));
                    if (r.Ok && r.Data != IntPtr.Zero && r.Len > 0 && r.Len <= 4 << 20) reply = Marshal.PtrToStringUTF8(r.Data, (int)r.Len);
                    ok = r.Ok;
                }
                finally { DisposeCallResult(p); }
            }
            if (!ok || reply == null) return false;
            return TvPlusReply.Parse(reply, keepDescription, out events);
        }

        /// <summary>The programme on air and its text, from the TV Plus schedule of the next hour (works for any channel, tuned or not).</summary>
        public static bool ReadPresent(ulong serviceId, long now, out long start, out long duration, out string title, out string description)
        {
            start = duration = 0; title = ""; description = "";
            List<GuideEvent> events;
            if (!ReadSchedule(serviceId, now, 3600, true, out events)) return false;
            GuideEvent e = TvPlusReply.At(events, now);
            if (e == null) return false;
            start = e.Start; duration = e.Duration; title = e.Title; description = e.Description;
            return true;
        }
    }
}
