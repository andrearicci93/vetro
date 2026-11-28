using System;
using System.IO;
using Tuner.Core;

internal static partial class Tests
{
    /// <summary>The source switch is a switch of its own: a saved "sources=0" must reach the tuner without touching the rest.</summary>
    private static void SourceTests()
    {
        Check(Array.IndexOf(Features.Names, "sources") >= 0, "sources is a known feature");
        Check(Features.Parse("motion=0\nsources=0\n").Contains("sources"), "sources=0 turns the source switch off");
        Check(!Features.Parse("motion=0\n").Contains("sources"), "the source switch stays on when not listed");
        Check(Features.Parse("sources=1").Count == 0, "only =0 turns a feature off");
        string featuresFile = Path.GetTempFileName();
        try
        {
            long clock = 0;
            File.WriteAllText(featuresFile, "motion=0\nsources=0\n");
            var live = new Features(featuresFile, () => clock);
            Check(!live.On("sources"), "the saved switch reaches the tuner on the first read");
            Check(live.On("list"), "the other features stay on");
            clock += 1000;
            File.WriteAllText(featuresFile, "motion=0\n");
            Check(live.On("sources"), "the switch takes effect without a restart");
        }
        finally { File.Delete(featuresFile); }

        Check(SourcePicker.WantSource(0, 3) == 0 && SourcePicker.WantSource(2, 3) == 2, "the source row maps to the TV's sources");
        Check(SourcePicker.WantSource(3, 3) == -1 && SourcePicker.WantSource(5, 3) == -1, "a filter capsule never asks for a mode change");
        Check(SourcePicker.TypeFilter(3, 3, 3) == 0 && SourcePicker.TypeFilter(5, 3, 3) == 2, "the filter row maps to the filter");
        Check(SourcePicker.TypeFilter(0, 3, 3) == -1, "the source row has no filter");
        Check(SourcePicker.IsEdit(10, 3, 7) && !SourcePicker.IsEdit(9, 3, 7), "the Edit Channels button follows the filter lines");
        Check(SourcePicker.GridMove(0, +1, true, 3, 7, true) == 3 && SourcePicker.GridMove(3, -1, true, 3, 7, true) == 0, "Down/Up crosses sources and filters in the same column");
        Check(SourcePicker.GridMove(4, +1, true, 3, 7, true) == 7 && SourcePicker.GridMove(7, +1, true, 3, 7, true) == 9, "Down steps a filter line and clamps on the short last line");
        Check(SourcePicker.GridMove(9, +1, true, 3, 7, true) == 10, "Down from the last filter reaches Edit Channels");
        Check(SourcePicker.GridMove(10, -1, true, 3, 7, true) == 9, "Up from Edit Channels returns to the last filter");
        Check(SourcePicker.GridMove(0, -1, true, 3, 7, true) == 0 && SourcePicker.GridMove(10, +1, true, 3, 7, true) == 10, "Up/Down stop at the ends of the grid");
        Check(SourcePicker.GridMove(3, -1, false, 3, 7, true) == 5 && SourcePicker.GridMove(5, +1, false, 3, 7, true) == 3, "Left/Right wraps inside a three-wide line");
        Check(SourcePicker.GridMove(10, +1, false, 3, 7, true) == 10 && SourcePicker.GridMove(10, -1, false, 3, 7, true) == 10, "Left/Right do nothing on the button");
        Check(SourcePicker.GridMove(1, +1, true, 2, 4, false) == 3 && SourcePicker.GridMove(3, -1, true, 2, 4, false) == 1, "lines keep the column when rows have different lengths");

        var store = new GuideStore();
        store.PutFailed(42, 100, 200);
        Check(store.Get(42) != null, "a channel is in the store");
        store.Clear();
        Check(store.Get(42) == null, "clearing the store drops the old channel (a service id can change with the mode)");
    }
}
