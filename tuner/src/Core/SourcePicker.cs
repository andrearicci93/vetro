using System;

namespace Tuner.Core
{
    /// <summary>
    /// The pure navigation of the source/filter panel: the TV's sources, then the channel-list filters, then the Edit Channels
    /// button, are one grid of <see cref="PerLine"/> capsules per line. -1 means "not on that row" for the two queries.
    /// </summary>
    internal static class SourcePicker
    {
        public const int PerLine = 3;

        /// <summary>The source index of a focus, or -1 when it is on the filter row or the button.</summary>
        public static int WantSource(int selected, int sourceCount) { return selected >= 0 && selected < sourceCount ? selected : -1; }

        /// <summary>The filter index of a focus, or -1 when it is on the source row or the button.</summary>
        public static int TypeFilter(int selected, int sourceCount, int typeCount)
        {
            return selected >= sourceCount && selected < sourceCount + typeCount ? selected - sourceCount : -1;
        }

        /// <summary>True when the focus is on the Edit Channels button after the two rows.</summary>
        public static bool IsEdit(int selected, int sourceCount, int typeCount) { return selected == sourceCount + typeCount; }

        private static int Lines(int n) { return (n + PerLine - 1) / PerLine; }

        /// <summary>
        /// Up/Down steps one grid line, keeping the column and clamping at the ends; Left/Right wraps inside the current line.
        /// The button is a line of its own with one capsule, so vertical movement reaches it from the last filter line.
        /// </summary>
        public static int GridMove(int selected, int delta, bool vertical, int sourceCount, int typeCount, bool hasEdit)
        {
            if (sourceCount <= 0) return 0;
            if (typeCount <= 0) typeCount = 1;
            int sourceLines = Lines(sourceCount), filterLines = Lines(typeCount);
            int rows = sourceLines + filterLines + (hasEdit ? 1 : 0);

            int section = 0, line = 0, col = 0;
            if (selected < sourceCount)
            {
                line = selected / PerLine; col = selected % PerLine;
            }
            else if (selected < sourceCount + typeCount)
            {
                section = 1;
                int i = selected - sourceCount;
                line = i / PerLine; col = i % PerLine;
            }
            else section = 2;

            if (vertical)
            {
                int row = (section == 0 ? line : section == 1 ? sourceLines + line : sourceLines + filterLines) + (delta < 0 ? -1 : 1);
                if (row < 0) row = 0;
                if (row >= rows) row = rows - 1;
                if (row < sourceLines) return Math.Min(row * PerLine + col, sourceCount - 1);
                if (row < sourceLines + filterLines)
                {
                    int first = (row - sourceLines) * PerLine;
                    return sourceCount + Math.Min(first + col, typeCount - 1);
                }
                return sourceCount + typeCount;
            }

            if (section == 2) return sourceCount + typeCount;                 // the button fills its line
            int count = section == 0 ? sourceCount : typeCount;
            int start = line * PerLine;
            int len = Math.Min(PerLine, count - start);
            col = ((col + delta) % len + len) % len;
            return (section == 0 ? 0 : sourceCount) + start + col;
        }
    }
}
