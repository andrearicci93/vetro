using System;
using System.Collections.Generic;
using System.IO;
using Launcher.Core;

namespace Launcher.Tests
{
    /// <summary>Pure checks of <see cref="OpticalSession"/>: when the volume pill may replace Samsung's banner on the optical output.</summary>
    internal static class OpticalSessionTests
    {
        private const int Up = -1, Down = -2;

        private static OpticalSample S(int status, int support, int level, int external, int mute = 0, int selection = 1)
        {
            return new OpticalSample { Selection = selection, Status = status, Support = support, Level = level, Mute = mute, External = external };
        }

        // Reported level, calculated level, infrared.
        private static OpticalSample A(int level, int external = 0) { return S(2, 15, level, external); }
        private static OpticalSample B(int level, int external) { return S(2, 13, level, external); }
        private static OpticalSample C(int external, int level = 50, int mute = 0) { return S(0, 0, level, external, mute); }

        private sealed class Fixture : ISourceControl, IDisposable
        {
            public readonly string FileName = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString());
            public readonly List<string> Events = new List<string>();
            public readonly List<string> Calls = new List<string>();
            public readonly ReceiverBanners Banners;
            public readonly OpticalSession Session;
            public readonly List<int> Levels = new List<int>();
            public readonly List<int> Directions = new List<int>();
            public int Bits, Hidden;
            public bool Ready = true;

            public Fixture()
            {
                Banners = new ReceiverBanners(this, () => Bits, FileName, volumeOnly: true);
                Session = new OpticalSession(Banners, () => Ready, Levels.Add, Directions.Add, () => Hidden++, Events.Add);
            }

            public int Shown { get { return Levels.Count + Directions.Count; } }
            public int Claims { get { return Calls.FindAll(c => c == "disable=volume").Count; } }

            public int Create(out IntPtr h) { h = new IntPtr(1); return 0; }
            public int SetAppId(IntPtr h, string id) { Calls.Add(id); return 0; }
            public int AddData(IntPtr h, string key, string value) { Calls.Add(key + "=" + value); return 0; }
            public int Send(IntPtr h) { Calls.Add("send"); return 0; }
            public void Destroy(IntPtr h) { Calls.Add("destroy"); }
            public void Dispose() { File.Delete(FileName); }

            // Fixed reasons only: no level, marker or other value ever reaches the log.
            public void Clean()
            {
                foreach (var e in Events)
                {
                    T.True(e.StartsWith("volume: optical ", StringComparison.Ordinal), "prefix: " + e);
                    foreach (char ch in e) if (char.IsDigit(ch)) { T.True(false, "no values logged: " + e); break; }
                }
            }
        }

        public static void Run()
        {
            T.Run("optical: samples", () =>
            {
                T.Eq(A(0).Mode(), OpticalSample.Reported, "reported");
                T.Eq(A(100).Mode(), OpticalSample.Reported, "reported at 100");
                T.Eq(B(30, 0).Mode(), OpticalSample.Calculated, "calculated");
                T.Eq(C(0).Mode(), OpticalSample.Infrared, "infrared");
                T.Eq(C(Up, level: -7, mute: 1).Mode(), OpticalSample.Infrared, "infrared ignores level and mute");
                T.Eq(default(OpticalSample).Mode(), OpticalSample.None, "default is unusable");
                foreach (int s in new[] { 0, 2, 5, -1 }) T.Eq(S(2, 15, 10, 0, selection: s).Mode(), OpticalSample.None, "selection " + s);
                foreach (int st in new[] { 1, 3, -1 }) T.Eq(S(st, 15, 10, 0).Mode(), OpticalSample.None, "status " + st);
                foreach (int m in new[] { 0, 5, 7, 12, 14, 31, -1 }) T.Eq(S(2, m, 10, 0).Mode(), OpticalSample.None, "support " + m);
                T.Eq(S(0, 15, 10, 0).Mode(), OpticalSample.None, "status 0 needs support 0");
                T.Eq(S(2, 0, 10, 0).Mode(), OpticalSample.None, "status 2 needs a support mask");
                T.True(A(-1).Mode() == OpticalSample.None && A(101).Mode() == OpticalSample.None, "level range");
                T.True(S(2, 15, 10, 0, mute: 1).Mode() == OpticalSample.None && S(2, 13, 10, 0, mute: -1).Mode() == OpticalSample.None, "muted or unknown mute");
                T.True(OpticalSample.Marker(1) == Up && OpticalSample.Marker(-1) == Down, "markers");
            });

            T.Run("optical: reported level is shown after a stable step and the claim", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, A(10));
                s.Tick(.06, A(10));
                T.Eq(f.Calls.Count, 0, "no claim without a change");
                s.Tick(.12, A(11));
                T.Eq(f.Calls.Count, 0, "no claim on the first sight of a change");
                s.Tick(.18, A(11));
                T.Eq(string.Join(",", f.Calls), "org.tizen.volume-app,disable=volume,called_app=vetrotvapp.svc,send,destroy", "claim after a stable change");
                T.Eq(f.Shown, 0, "not before the acknowledgement");
                f.Bits = 2;
                s.Tick(.24, A(11));
                T.True(f.Levels.Count == 1 && f.Levels[0] == 11 && f.Directions.Count == 0, "reported level shown");
                s.Key(.3, 1, A(11));
                s.Tick(.36, A(12));
                s.Tick(.42, A(12));
                T.True(f.Levels.Count == 2 && f.Levels[1] == 12, "next step");
                T.Eq(f.Claims, 1, "one claim per burst");
                T.Eq(string.Join(",", f.Events), "volume: optical shown", "one event per burst");
                T.True(s.Tick(2.5, A(12)), "release after the pill fades");
                T.True(f.Hidden == 1 && !s.Active && f.Banners.Restoring, "hidden and restoring");
                f.Bits = 0;
                T.True(!s.Tick(2.8, A(12)) && !File.Exists(f.FileName), "restored, marker file gone");
                f.Clean();
            });

            T.Run("optical: reported level never predicts and ignores markers", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, A(100, Down));
                    s.Tick(.06, A(100, Up));
                    s.Tick(.12, A(100, Up));
                    T.True(f.Calls.Count == 0 && f.Shown == 0, "a marker alone shows nothing");
                    T.True(!s.Tick(.81, A(100, Up)) && !s.Active, "no change confirmed");
                    T.Eq(f.Events[0], "volume: optical no change confirmed", "reason");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    s.Tick(.12, A(12));
                    T.Eq(f.Calls.Count, 0, "a moving level is not stable yet");
                    s.Tick(.18, A(12));
                    T.Eq(f.Claims, 1, "claim once the newest level holds");
                    f.Bits = 2;
                    s.Tick(.24, A(12));
                    T.True(f.Levels.Count == 1 && f.Levels[0] == 12, "only the newest stable level");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    T.True(!s.Tick(.6, A(11)) && f.Calls.Count == 0, "a stable read after a stalled UI is too late");
                    T.Eq(f.Events[0], "volume: optical confirmed too late", "reason");
                }
            });

            T.Run("optical: relative changes show direction without infrared", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, -1, B(30, 0));
                    s.Tick(.06, B(29, 0));
                    T.Eq(f.Claims, 0, "wait for a stable step");
                    s.Tick(.12, B(29, 0));
                    T.Eq(f.Claims, 1, "claim after the stable step");
                    f.Bits = 2;
                    s.Tick(.18, B(29, 0));
                    T.True(f.Directions.Count == 1 && f.Directions[0] == -1 && f.Levels.Count == 0, "direction only, never the level");
                    s.Key(.35, -1, B(29, 0));
                    s.Tick(.4, B(28, 0));
                    s.Tick(.46, B(28, 0));
                    T.True(f.Directions.Count == 2 && f.Directions[1] == -1, "repeat with a new step extends");
                    f.Clean();
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, B(30, 0));
                    s.Tick(.06, B(30, Up));
                    s.Tick(.12, B(30, Up));
                    T.Eq(f.Calls.Count, 0, "a marker alone is not enough");
                    T.True(!s.Tick(.81, B(30, Up)) && !s.Active, "no change confirmed");
                }
                foreach (var external in new[] { Up, Down })
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, B(30, Up));
                    s.Tick(.06, B(31, external));
                    s.Tick(.12, B(31, external));
                    T.Eq(f.Claims, 1, "IR markers are irrelevant to relative control");
                    f.Bits = 2;
                    s.Tick(.18, B(31, external));
                    T.True(f.Directions.Count == 1 && f.Directions[0] == 1 && f.Levels.Count == 0, "relative up");
                }
            });

            T.Run("optical: infrared needs a new matching marker", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up, level: 3, mute: 1));
                    T.Eq(f.Calls.Count, 0, "first sight only");
                    s.Tick(.12, C(Up, level: 90));
                    T.Eq(f.Claims, 1, "stable marker claims; level and mute ignored");
                    f.Bits = 2;
                    s.Tick(.18, C(Up));
                    T.True(f.Directions.Count == 1 && f.Directions[0] == 1, "up shown");
                    f.Clean();
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(Up));
                    s.Tick(.06, C(Up));
                    s.Key(.1, 1, C(Up));
                    s.Tick(.12, C(Up));
                    T.True(f.Calls.Count == 0 && f.Shown == 0, "a stale identical marker never confirms, repeats or not");
                    T.True(!s.Tick(.81, C(Up)) && !s.Active, "no change confirmed");
                    s.Key(1, 1, C(Up));
                    s.Tick(1.06, C(Up));
                    s.Tick(1.12, C(Up));
                    T.Eq(f.Calls.Count, 0, "a new burst starts stale again");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, -1, C(0));
                    T.True(!f.Session.Tick(.06, C(Up)) && f.Calls.Count == 0, "marker against the key");
                    T.Eq(f.Events[0], "volume: optical marker against key", "reason");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(7));
                    s.Tick(.06, C(Up));
                    T.True(!s.Tick(.12, C(0)) && f.Calls.Count == 0, "a flapping marker is not stable");
                    T.Eq(f.Events[0], "volume: optical not stable", "reason");
                }
            });

            T.Run("optical: infrared repeats extend only after a fresh observation", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, C(0));
                s.Tick(.06, C(Up));
                s.Key(.1, 1, C(Up));
                s.Tick(.12, C(Up));
                f.Bits = 2;
                s.Tick(.18, C(Up));
                T.Eq(f.Directions.Count, 1, "shown once while the claim settled");
                s.Key(.2, 1, C(Up));
                s.Tick(.24, C(Up));
                s.Tick(.3, C(Up));
                T.True(f.Directions.Count == 2 && f.Directions[1] == 1, "a forwarded repeat extends the indication");
                T.True(s.Tick(.36, C(Up)) && f.Directions.Count == 2, "no repeat, no extension");
                T.True(s.Tick(.42, C(Up)) && s.Active, "still holding");
                T.True(s.Tick(.48, C(0)) && s.Active, "a cleared marker is not a key");
                s.Key(.5, 1, C(0));
                s.Tick(.54, C(0));
                T.Eq(f.Directions.Count, 2, "no marker yet after the clear");
                s.Tick(.6, C(Up));
                s.Tick(.66, C(Up));
                T.Eq(f.Directions.Count, 3, "marker recovery: the next marker is new again");
                s.Tick(.72, C(Down));
                T.Eq(f.Events[f.Events.Count - 1], "volume: optical marker against key", "opposite marker without a key");
                T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring, "hidden and restoring");
                f.Clean();
            });

            T.Run("optical: a new marker with no key pending is external", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, C(0));
                s.Tick(.06, C(Up));
                s.Tick(.12, C(Up));
                f.Bits = 2;
                s.Tick(.18, C(Up));
                T.Eq(f.Directions.Count, 1, "shown");
                s.Tick(.24, C(5));
                T.True(s.Tick(.3, C(Up)) && !s.Active, "fresh marker without a key");
                T.Eq(f.Events[f.Events.Count - 1], "volume: optical external change", "reason");
            });

            T.Run("optical: reversal and marker recovery", () =>
            {
                using (var f = new Fixture())
                {
                    // The previous burst left the up marker: down first, then up again is new.
                    var s = f.Session;
                    s.Key(0, -1, C(Up));
                    s.Tick(.06, C(Down));
                    s.Tick(.12, C(Down));
                    f.Bits = 2;
                    s.Tick(.18, C(Down));
                    T.True(f.Directions.Count == 1 && f.Directions[0] == -1, "down shown");
                    s.Key(.2, 1, C(Down));
                    T.Eq(f.Hidden, 1, "hide the old sign immediately on reversal");
                    s.Tick(.24, C(Down));
                    T.Eq(f.Directions.Count, 1, "the down marker is not evidence for up");
                    s.Tick(.3, C(Up));
                    s.Tick(.36, C(Up));
                    T.True(f.Directions.Count == 2 && f.Directions[1] == 1, "up after reversal");
                    T.Eq(f.Claims, 1, "one claim");
                }
                using (var f = new Fixture())
                {
                    // A reported step seen for the up key is not shown after a down key.
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    s.Key(.08, -1, A(11));
                    s.Tick(.12, A(11));
                    T.True(s.Active && f.Calls.Count == 0, "old step dropped");
                    s.Tick(.18, A(10));
                    s.Tick(.24, A(10));
                    f.Bits = 2;
                    s.Tick(.3, A(10));
                    T.True(f.Levels.Count == 1 && f.Levels[0] == 10, "down step shown");
                    T.True(s.Tick(.36, A(11)) && !s.Active && f.Hidden == 1 && f.Banners.Restoring, "late up step fails closed");
                }
                using (var f = new Fixture())
                {
                    // Reversal before the first tick uses the latest baseline.
                    var s = f.Session;
                    s.Key(0, 1, B(30, 0));
                    s.Key(.03, -1, B(31, Up));
                    s.Tick(.06, B(30, Down));
                    s.Tick(.12, B(30, Down));
                    f.Bits = 2;
                    s.Tick(.18, B(30, Down));
                    T.True(f.Directions.Count == 1 && f.Directions[0] == -1, "new direction wins");
                }
                using (var f = new Fixture())
                {
                    // A repeat whose sample already holds the previous change keeps the baseline.
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Key(.03, 1, C(Up));
                    s.Tick(.06, C(Up));
                    s.Tick(.12, C(Up));
                    T.Eq(f.Claims, 1, "the first press's marker is still new");
                }
            });

            T.Run("optical: zero, direction and route changes", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, -1, A(1));
                    s.Tick(.06, A(0));
                    s.Tick(.12, A(0));
                    f.Bits = 2;
                    s.Tick(.18, A(0));
                    T.True(f.Levels.Count == 1 && f.Levels[0] == 0, "1 to 0 is a real step");
                }
                foreach (var pair in new[] { new[] { A(5), A(0) }, new[] { B(5, 0), B(0, Down) } })
                {
                    using var f = new Fixture();
                    f.Session.Key(0, -1, pair[0]);
                    T.True(!f.Session.Tick(.06, pair[1]) && !f.Session.Active, "5 to 0 is ambiguous");
                    T.Eq(f.Events[0], "volume: optical ambiguous zero", "reason");
                }
                foreach (var pair in new[] { new[] { A(10), A(9) }, new[] { B(10, 0), B(9, 0) } })
                {
                    using var f = new Fixture();
                    f.Session.Key(0, 1, pair[0]);
                    T.True(!f.Session.Tick(.06, pair[1]) && f.Calls.Count == 0, "up key, level went down");
                    T.Eq(f.Events[0], "volume: optical level against key", "reason");
                }
                foreach (var next in new[] { B(11, Up), C(Up), S(1, 15, 11, 0), S(2, 15, 11, 0, selection: 2) })
                {
                    using var f = new Fixture();
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    s.Tick(.12, A(11));
                    f.Bits = 2;
                    s.Tick(.18, A(11));
                    T.Eq(f.Levels.Count, 1, "shown before the route change");
                    T.True(s.Tick(.24, next), "route change: wait for restoration");
                    T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring, "hidden and restoring");
                    f.Bits = 0;
                    T.True(!s.Tick(.5, next) && !File.Exists(f.FileName), "restored");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 1, A(10));
                    f.Session.Key(.05, 1, C(0));
                    T.True(!f.Session.Active, "a key on another route ends the burst");
                    T.Eq(f.Events[0], "volume: optical route changed", "reason");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 2, C(0));
                    T.True(!f.Session.Active, "only +1 and -1");
                    f.Session.Key(0, 1, S(2, 15, 10, 0, mute: 1));
                    T.True(!f.Session.Active, "a muted key never starts a burst");
                    f.Session.Key(0, 1, default(OpticalSample));
                    T.True(!f.Session.Active, "an unread sample never starts a burst");
                    f.Clean();
                }
            });

            T.Run("optical: no change, repeats and unusable reads", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, A(100));
                    s.Tick(.06, A(100));
                    s.Key(.5, 1, A(100));
                    s.Tick(.6, A(100));
                    s.Key(.7, 1, A(100));
                    T.True(!s.Tick(.81, A(100)) && !s.Active, "repeats do not extend lost feedback");
                    T.True(f.Calls.Count == 0 && f.Shown == 0, "Samsung keeps the banner");
                }
                foreach (var bad in new[] { S(2, 15, 11, 0, mute: 1), S(2, 15, 101, 0), default(OpticalSample) })
                {
                    using var f = new Fixture();
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    s.Tick(.12, A(11));
                    f.Bits = 2;
                    s.Tick(.18, A(11));
                    T.Eq(f.Levels.Count, 1, "shown before the bad read");
                    T.True(s.Tick(.24, bad), "bad read: wait for restoration");
                    T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring, "hidden and restoring");
                    f.Bits = 0;
                    T.True(!s.Tick(.5, bad) && !File.Exists(f.FileName), "restored");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, A(10));
                    s.Tick(.06, A(11));
                    s.Tick(.12, A(11));
                    f.Bits = 2;
                    s.Tick(.18, A(11));
                    T.True(s.Tick(.3, A(12)) && !s.Active, "a level change with no key pending");
                    T.Eq(f.Events[f.Events.Count - 1], "volume: optical external change", "reason");
                }
            });

            T.Run("optical: stop, lost acknowledgement and display failures restore", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up));
                    s.Tick(.12, C(Up));
                    f.Bits = 2;
                    s.Tick(.18, C(Up));
                    T.True(s.Stop(.2), "mute or failed handoff: restore pending");
                    T.True(f.Hidden == 1 && !s.Active, "hidden at once");
                    T.True(s.Tick(.3, C(Up)), "timer keeps retrying");
                    T.True(s.Tick(.46, C(Up)), "retry sent");
                    f.Bits = 0;
                    T.True(!s.Tick(.75, C(Up)) && !File.Exists(f.FileName), "restored");
                    T.Eq(f.Calls.FindAll(c => c == "enable=volume").Count, 2, "bounded retries");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up));
                    s.Tick(.12, C(Up));
                    f.Bits = 2;
                    s.Tick(.18, C(Up));
                    s.Stop(.2);
                    T.True(f.Banners.Restoring, "restoring");
                    s.Key(.22, 1, C(Up));
                    T.True(!s.Active, "a key during restoration does not start a burst");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up));
                    s.Tick(.12, C(Up));
                    f.Bits = 1;
                    s.Tick(.3, C(Up));
                    T.True(s.Active && f.Shown == 0, "partial acknowledgement waits");
                    T.True(s.Tick(.6, C(Up)) && !s.Active, "acknowledgement lost");
                    T.True(f.Banners.Restoring && f.Shown == 0, "restoring, never shown");
                    T.Eq(f.Events[0], "volume: optical banner acknowledgement lost", "reason");
                }
                using (var f = new Fixture { Ready = false })
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up));
                    T.True(!s.Tick(.12, C(Up)) && f.Calls.Count == 0, "window could not be prepared");
                    T.Eq(f.Events[0], "volume: optical display unavailable", "reason");
                }
                using (var f = new Fixture { Bits = 2 })
                {
                    var s = f.Session;
                    s.Key(0, 1, C(0));
                    s.Tick(.06, C(Up));
                    T.True(!s.Tick(.12, C(Up)) && f.Calls.Count == 0, "someone else holds a banner");
                }
            });
        }
    }
}
