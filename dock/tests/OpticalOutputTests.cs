using System;
using System.Collections.Generic;
using Launcher.Core;

namespace Launcher.Tests
{
    internal static class OpticalOutputTests
    {
        public static void Run()
        {
            T.Run("optical: only a complete read of the current route can start feedback", () =>
            {
                const string route = "file/private/sound/feature/SpeakerSelection";
                const string status = "memory/org.tizen.bt-settings-external-controller/ext_bt_spp_spdif_status";
                const string support = "memory/menu/network/screenmirroring/volume_support_optical";
                const string level = "memory/menu/network/screenmirroring/get_volume_level_optical";
                const string mute = "memory/menu/network/screenmirroring/get_volume_mute_optical";
                const string command = "memory/tv-viewer/ext_volume";
                var data = new Dictionary<string, int> {
                    [route] = 1, [status] = 2, [support] = 15, [level] = 34, [mute] = 0
                };
                int selected = 1;
                string missing = null;
                bool Select(out int value) { value = selected; return selected >= 0; }
                int Read(string key, out int value)
                {
                    value = data[key];
                    return key == missing ? -1 : 0;
                }
                OpticalSample Sample() => OpticalOutput.Read(Select, Read);
                var s = Sample();
                T.True(s.Selection == 1 && s.Status == 2 && s.Support == 15 && s.Level == 34 && s.Mute == 0,
                    "OneControl with no external command key");
                foreach (string key in data.Keys)
                {
                    missing = key;
                    T.Eq(Sample().Selection, 0, "missing " + key);
                }
                missing = null;
                foreach (int i in new[] { -1, 0, 2, 5, 6, 9, 11, 18 })
                {
                    selected = i;
                    T.Eq(Sample().Selection, 0, "native selection " + i);
                }
                selected = 1;
                data[route] = 9;
                T.Eq(Sample().Selection, 0, "stored route disagrees");
                data[route] = 1;
                int Transition(string key, out int value)
                {
                    int result = Read(key, out value);
                    if (key == status) data[status] = 0;
                    return result;
                }
                T.Eq(OpticalOutput.Read(Select, Transition).Selection, 0, "controller disconnected during read");
                T.Eq(Sample().Selection, 0, "stale capabilities after disconnect");
                data[status] = 1;
                T.Eq(Sample().Selection, 0, "negotiating");
                data[status] = 2;
                data[support] = 13;
                T.Eq(Sample().Support, 13, "relative mode");
                data.Remove(level);
                T.Eq(Sample().Selection, 0, "reader exception");
                data.Remove(mute);
                data[status] = data[support] = 0;
                data[command] = -2;
                s = Sample();
                T.True(s.Selection == 1 && s.External == -2, "IR works without level or mute");
                missing = command;
                T.Eq(Sample().Selection, 0, "failed IR read");
            });

            T.Run("optical: command geometry has room for a speaker and sign with no scale", () =>
            {
                foreach (var edge in new[] { VolumeEdge.Left, VolumeEdge.Right, VolumeEdge.Top, VolumeEdge.Bottom })
                {
                    var p = VolumePlacement.For(edge, 1920, 1080);
                    var c = p.Command();
                    T.True(p.WinX == c.WinX && p.WinY == c.WinY && p.WinW == c.WinW && p.WinH == c.WinH, "reuse window " + edge);
                    T.True(c.BodyX * 2 + c.BodyW == p.BodyX * 2 + p.BodyW &&
                           c.BodyY * 2 + c.BodyH == p.BodyY * 2 + p.BodyH, "same centre " + edge);
                    T.True(c.TrackH == 0 && c.TrackW == 0, "no implied level");
                    int half = VolumePlacement.SignSize / 2;
                    T.True(c.NumberCenterX - half >= c.BodyX && c.NumberCenterX + half <= c.BodyX + c.BodyW &&
                           c.NumberCenterY - half >= c.BodyY && c.NumberCenterY + half <= c.BodyY + c.BodyH, "sign inside " + edge);
                    T.True(c.Vertical ? c.NumberCenterY + half < c.IconY : c.IconX + VolumePlacement.IconSize < c.NumberCenterX - half,
                        "clear gap " + edge);
                }
            });
        }
    }
}
