namespace Tuner.Core
{
    /// <summary>
    /// Which address of an IPTV channel the player opens next. A channel has a main stream and variants (<see cref="IptvEntry.Streams"/>). When the
    /// stream in use fails (<see cref="Failed"/>) the same address is opened again, up to <see cref="SameAddressRetries"/> times, before the next
    /// variant is tried; once every variant has failed there is no next one. A variant (not the main stream) that played for
    /// <see cref="StableSeconds"/> before it failed counts as stable: after its own retries the player goes back to the main stream instead of
    /// on to the next variant. Pure: the clock is given, nothing else is read.
    /// </summary>
    internal sealed class IptvFailover
    {
        public const int SameAddressRetries = 2;
        public const long StableSeconds = 10 * 60;
        /// <summary>A stream that played this long is healthy: what it used up before (retries, variants given up) is forgotten.</summary>
        public const long HealthySeconds = 60;

        private readonly int _count;
        private int _index, _retries, _givenUp;
        private bool _stable;
        private long _playingSince = -1;

        public IptvFailover(int streams) { _count = streams < 1 ? 1 : streams; }

        /// <summary>The variant in use (0 is the main stream).</summary>
        public int Index { get { return _index; } }

        /// <summary>The stream opened by the player starts to play (its picture or position moves). Only the first call per opening counts.</summary>
        public void Playing(long now)
        {
            if (_playingSince < 0) _playingSince = now;
        }

        /// <summary>The stream in use failed (an error, the end of a live stream, a stall, no start in time). Returns the variant to open, which is the same one while it has retries left; -1: nothing is left to try.</summary>
        public int Failed(long now)
        {
            long played = _playingSince < 0 ? 0 : now - _playingSince;
            _playingSince = -1;
            if (played >= HealthySeconds) { _retries = 0; _givenUp = 0; }
            if (played >= StableSeconds) _stable = true;
            if (_retries < SameAddressRetries) { _retries++; return _index; }
            _retries = 0;
            if (_stable && _index != 0)
            {
                _stable = false;
                _givenUp = 1;                                  // the variant it leaves counts; the main stream is tried afresh
                _index = 0;
                return 0;
            }
            _stable = false;
            if (++_givenUp >= _count) return -1;
            _index = (_index + 1) % _count;
            return _index;
        }
    }
}
