using System;
using System.IO;

namespace Launcher.Core
{
    // Request only the banners the current output can replace. Do not write the TV's
    // global banner setting: other panels use it and it also affects the key guide.
    internal sealed class ReceiverBanners
    {
        private readonly ISourceControl _control;
        private readonly Func<int> _read;
        private readonly string _pending;
        private readonly int _mask;
        private readonly string _names;
        private double _deadline, _retryAt;
        private int _attempts;
        private bool _restoring, _confirmed, _enableSent;

        public ReceiverBanners(ISourceControl control, Func<int> read, string pending, bool volumeOnly = false)
        {
            _control = control;
            _read = read;
            _pending = pending;
            // Mute is bit 0, volume bit 1. Bluetooth and optical leave mute to Samsung.
            _mask = volumeOnly ? 2 : 3;
            _names = volumeOnly ? "volume" : "mute|volume";
            Owned = File.Exists(pending);
        }

        public bool Owned { get; private set; }
        public bool Restoring { get { return Owned && _restoring; } }

        private bool Send(bool enable)
        {
            IntPtr handle;
            try
            {
                if (_control.Create(out handle) != 0 || handle == IntPtr.Zero) return false;
                try
                {
                    return _control.SetAppId(handle, "org.tizen.volume-app") == 0 &&
                        _control.AddData(handle, enable ? "enable" : "disable", _names) == 0 &&
                        _control.AddData(handle, "called_app", "vetrotvapp.svc") == 0 &&
                        _control.Send(handle) == 0;
                }
                finally
                {
                    // Cleanup failure cannot undo an accepted request.
                    try { _control.Destroy(handle); } catch (Exception) { }
                }
            }
            catch (Exception) { return false; }
        }

        // Capture the only initial state we know how to restore. Leave any existing
        // volume/mute claim alone. A kill between sending and reading needs recovery too.
        public bool Begin(double now)
        {
            if (Owned) return false;
            int bits = _read();
            if (bits < 0 || (bits & _mask) != 0) return false;
            try { using (File.Open(_pending, FileMode.CreateNew, FileAccess.Write)) { } }
            catch (Exception) { return false; }
            Owned = true;
            _restoring = _confirmed = _enableSent = false;
            _attempts = 0;
            _deadline = now + 0.45;
            if (Send(false)) return true;
            // No accepted request. Never enable someone else's banners on a send error.
            Forget();
            return false;
        }

        private void Forget()
        {
            try { File.Delete(_pending); } catch (Exception) { }
            Owned = false;
        }

        // AppControl dispatch is asynchronous. Do not show the replacement until
        // all requested bits are visible. A lost acknowledgement ends this attempt.
        public bool Ready(double now)
        {
            if (!Owned || _restoring) return false;
            int bits = _read();
            if ((_confirmed || now < _deadline) && bits >= 0 && (bits & _mask) == _mask)
            {
                _confirmed = true;
                return true;
            }
            if (_confirmed || bits < 0 || now >= _deadline) Restore(now);
            return false;
        }

        // The regular timer drives retries. On a failed readback leave the marker
        // in place for the next launcher start or the service's stop helper.
        public bool Restore(double now)
        {
            if (!Owned) return false;
            if (_restoring)
            {
                if (now < _retryAt) return true;
                int bits = _read();
                if (_enableSent && bits >= 0 && (bits & _mask) == 0)
                {
                    Forget();
                    return false;
                }
                if (_attempts >= 3) return false;
            }
            _restoring = true;
            _attempts++;
            if (Send(true)) _enableSent = true;
            _retryAt = now + 0.25;
            return true;
        }
    }
}
