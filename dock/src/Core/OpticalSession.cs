using System;

namespace Launcher.Core
{
    // One read of the local volume keys while sound goes to the optical output.
    // The default value is unusable: Selection must be read as the optical output.
    internal struct OpticalSample
    {
        public const int None = 0, Reported = 1, Calculated = 2, Infrared = 3;

        public int Selection, Status, Support, Level, Mute, External;

        // Reported: the TV reports an absolute level, which may differ from the soundbar.
        // Calculated: the TV may compute the level itself (show only a direction).
        // Infrared: keys go out as IR, Level and Mute mean nothing (show only a direction).
        public int Mode()
        {
            if (Selection != OpticalOutput.Speaker) return None;
            if (Status == 2 && Mute == 0 && Level >= 0 && Level <= 100)
            {
                if (Support == 15) return Reported;
                if (Support == 13) return Calculated;
                return None;
            }
            if (Status == 0 && Support == 0) return Infrared;
            return None;
        }

        // External markers written for a forwarded key: -1 up, -2 down.
        public static int Marker(int direction) { return direction > 0 ? -1 : -2; }
    }

    // One burst of volume up/down keys on the optical output. All transitions run on the
    // UI thread. Nothing is guessed: a level is shown only when Samsung reported it, and a
    // direction requires a relative step or a fresh IR marker, stable over consecutive ticks.
    internal sealed class OpticalSession
    {
        private const double ExpectSeconds = 0.8, StableSeconds = 0.5;

        private readonly ReceiverBanners _banners;
        private readonly Func<bool> _prepare;
        private readonly Action<int> _showLevel, _showDirection;
        private readonly Action _hide;
        private readonly Action<string> _log;

        private int _mode, _direction, _base, _ext;
        private bool _fresh;
        private bool _candidate, _pending;
        private int _candLevel, _pendingLevel;
        private double _candAt, _until, _expectBy;
        private bool _expecting, _visible;

        public OpticalSession(ReceiverBanners banners, Func<bool> prepare, Action<int> showLevel,
            Action<int> showDirection, Action hide, Action<string> log)
        {
            _banners = banners;
            _prepare = prepare;
            _showLevel = showLevel;
            _showDirection = showDirection;
            _hide = hide;
            _log = log;
        }

        public bool Active { get; private set; }

        // Called before the key is forwarded: the sample is the state before this press.
        public void Key(double now, int direction, OpticalSample local)
        {
            if (_banners.Restoring) { Stop(now); return; }
            if (direction != 1 && direction != -1) { Fallback(now, "unknown key"); return; }
            int mode = local.Mode();
            if (mode == OpticalSample.None) { Fallback(now, "unavailable"); return; }
            if (!Active)
            {
                Active = true;
                _mode = mode;
                _direction = direction;
                Rebase(local);
            }
            else if (mode != _mode) { Fallback(now, "route changed"); return; }
            else if (direction != _direction)
            {
                // Evidence already seen belongs to the other key: never show it for this one.
                if (_visible && _mode != OpticalSample.Reported) { _visible = false; _hide(); }
                _direction = direction;
                Rebase(local);
            }
            // A same-direction repeat never rebases: its sample may already hold the
            // previous press's change, which a tick has not seen yet.
            // Repeats must not prolong a loss of feedback indefinitely.
            if (!_expecting) _expectBy = now + ExpectSeconds;
            _expecting = true;
            _until = Math.Max(_until, now + VolumeFade.HoldSeconds);
        }

        private void Rebase(OpticalSample local)
        {
            // Any baseline is allowed, but a marker already present is never fresh.
            _base = local.Level;
            _ext = local.External;
            _fresh = _candidate = _pending = false;
        }

        private bool Fallback(double now, string reason)
        {
            _log("volume: optical " + reason);
            return Stop(now);
        }

        public bool Stop(double now)
        {
            Active = _expecting = false;
            _fresh = _candidate = _pending = false;
            _until = 0;
            bool retry = _banners.Restore(now);
            if (_visible) { _visible = false; _hide(); }
            return retry;
        }

        // The evidence still describes the device as it is now.
        private bool Holds(OpticalSample local, int level)
        {
            if (_mode == OpticalSample.Infrared)
                return _fresh && local.External == OpticalSample.Marker(_direction);
            return local.Level == level;
        }

        private void Candidate(double now, int level)
        {
            _candidate = true;
            _candLevel = level;
            _candAt = now;
            _pending = false;
            _expecting = false;
        }

        // True keeps the timer alive, including while waiting for an enable acknowledgement.
        public bool Tick(double now, OpticalSample local)
        {
            if (!Active || now >= _until) return Stop(now);
            int mode = local.Mode();
            if (mode == OpticalSample.None) return Fallback(now, "unavailable");
            if (mode != _mode) return Fallback(now, "route changed");
            if (_expecting && now >= _expectBy) return Fallback(now, "no change confirmed");

            bool ready = _banners.Ready(now);
            if (_banners.Restoring) return Fallback(now, "banner acknowledgement lost");

            bool hadCandidate = _candidate;

            if (_mode == OpticalSample.Infrared && local.External != _ext)
            {
                int marker = OpticalSample.Marker(_direction);
                if (local.External == OpticalSample.Marker(-_direction)) return Fallback(now, "marker against key");
                if (local.External == marker)
                {
                    // A new marker with no key pending came from somewhere else.
                    if (!_expecting) return Fallback(now, "external change");
                    _fresh = true;
                }
                else _fresh = false;   // cleared: the next marker counts as new again
                _ext = local.External;
            }

            if (_mode != OpticalSample.Infrared && local.Level != _base)
            {
                // A change after the last shown step must not keep the Samsung banner disabled.
                if (!_expecting && _visible && !_candidate && !_pending)
                    return Fallback(now, "external change");
                // A drop to zero from above one may be a reset or a lost read, not a step.
                if (local.Level == 0 && _base > 1) return Fallback(now, "ambiguous zero");
                if ((local.Level - _base) * _direction < 0) return Fallback(now, "level against key");
                _base = local.Level;
                Candidate(now, local.Level);
                hadCandidate = false;
            }

            if (_mode == OpticalSample.Infrared && _expecting && Holds(local, 0))
            {
                // A repeat after a fresh observation extends the indication; evidence already
                // waiting to show covers it without restarting the stability check.
                if (_candidate || _pending) _expecting = false;
                else { Candidate(now, 0); hadCandidate = false; }
            }

            if (hadCandidate && _candidate)
            {
                if (!Holds(local, _candLevel)) return Fallback(now, "not stable");
                if (now - _candAt > StableSeconds) return Fallback(now, "confirmed too late");
                _candidate = false;
                _pending = true;
                _pendingLevel = _candLevel;
                if (!_banners.Owned && (!_prepare() || !_banners.Begin(now)))
                    return Fallback(now, "display unavailable");
            }

            if (_pending && ready)
            {
                if (!Holds(local, _pendingLevel)) return Fallback(now, "not stable");
                bool first = !_visible;
                _visible = true;
                if (_mode == OpticalSample.Reported) _showLevel(_pendingLevel);
                else _showDirection(_direction);
                if (first) _log("volume: optical shown");
                _pending = false;
                _until = now + VolumeFade.HoldSeconds + VolumeFade.FadeOutSeconds;
            }
            return true;
        }
    }
}
