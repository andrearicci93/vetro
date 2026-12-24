using System;
using System.Collections.Generic;
using Launcher.Core;

namespace Launcher.Tests
{
    internal static class BluetoothOutputTests
    {
        public static void Run()
        {
            T.Run("Bluetooth: reject a partial or folded route and any unreadable field", () =>
            {
                const string stored = "file/private/sound/feature/SpeakerSelection";
                const string prefix = "memory/menu/network/screenmirroring/";
                var data = new Dictionary<string, int> {
                    [stored] = 5, [prefix + "volume_support_bt"] = 15,
                    [prefix + "get_volume_level_bt"] = 34, [prefix + "get_volume_mute_bt"] = 0
                };
                int route = 5;
                bool Select(out int value) { value = route; return route >= 0; }
                string failed = null;
                int Read(string key, out int value) { value = data[key]; return key == failed ? -1 : 0; }
                var sample = BluetoothOutput.Read(Select, Read);
                T.True(sample.Usable() && sample.Level == 34, "absolute level read intact");
                foreach (string key in data.Keys)
                {
                    failed = key;
                    T.True(!BluetoothOutput.Read(Select, Read).Usable(), "failed " + key);
                }
                failed = null;
                data[stored] = 6;
                T.True(!BluetoothOutput.Read(Select, Read).Usable(), "selection folded to 5");
                data[stored] = 5;
                route = 6;
                T.True(!BluetoothOutput.Read(Select, Read).Usable(), "dual route");
                route = -1;
                T.True(!BluetoothOutput.Read(Select, Read).Usable(), "unreadable route");
                route = 5;
                data.Clear();
                T.True(!BluetoothOutput.Read(Select, Read).Usable(), "reader exception");
            });

            T.Run("Bluetooth: one unambiguous connected speaker", () =>
            {
                var a = new BondedDevice { Address = "A", Connected = true, MajorClass = 4 };
                var b = new BondedDevice { Address = "B", Connected = false, MajorClass = 4 };
                var remote = new BondedDevice { Address = "K", Connected = true, MajorClass = 5 };
                T.Eq(BluetoothOutput.SingleSpeaker(new[] { b, remote, a }), "A", "skip disconnected and non-audio");
                T.True(BluetoothOutput.SingleSpeaker(new[] { b, remote }) == null, "no speaker");
                b.Connected = true;
                T.True(BluetoothOutput.SingleSpeaker(new[] { a, b }) == null, "two speakers");
                b.MajorClass = 0;
                T.True(BluetoothOutput.SingleSpeaker(new[] { b, a }) == null, "unknown class");
                a.Address = null;
                T.True(BluetoothOutput.SingleSpeaker(new[] { a }) == null, "missing identity");
            });
        }
    }
}
