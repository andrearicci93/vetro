namespace Tuner.Core
{
    internal static class MonotonicClock
    {
#if NETCOREAPP2_0
        public static long Milliseconds => (long)(System.Diagnostics.Stopwatch.GetTimestamp() * (1000.0 / System.Diagnostics.Stopwatch.Frequency));
#else
        public static long Milliseconds => System.Environment.TickCount64;
#endif
    }
}