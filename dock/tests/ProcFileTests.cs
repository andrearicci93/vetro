using System;
using System.IO;
using System.Runtime.InteropServices;
using Launcher.Native;

namespace Launcher.Tests
{
    internal static class ProcFileTests
    {
        public static void Run()
        {
            if (!RuntimeInformation.IsOSPlatform(OSPlatform.Linux)) return;
            T.Run("Task manager reads procfs and reuses the buffer without truncation", () =>
            {
                var reader = new ProcFile();
                T.True(reader.ReadText("/proc/self/stat").StartsWith(Libc.getpid() + " (", StringComparison.Ordinal), "live process stat");
                string path = Path.GetTempFileName();
                try
                {
                    T.Eq(reader.ReadText(path), "", "empty file");
                    string split = new string('x', 4095) + "€";
                    File.WriteAllText(path, split);
                    T.Eq(reader.ReadText(path), split, "UTF-8 across a read boundary");
                    File.WriteAllText(path, new string('a', ProcFile.MaxBytes));
                    T.Eq(reader.ReadText(path).Length, ProcFile.MaxBytes, "exact limit");
                    File.AppendAllText(path, "b");
                    T.Eq(reader.ReadText(path), "", "reject rather than truncate");
                    File.WriteAllText(path, "short");
                    T.Eq(reader.ReadText(path), "short", "no old bytes in the next sample");
                }
                finally { File.Delete(path); }
                T.Eq(reader.ReadText(path), "", "vanished file");
            });
        }
    }
}
