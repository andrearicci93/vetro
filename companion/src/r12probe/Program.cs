using System;
using System.IO;

namespace R12Probe
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            Console.WriteLine("R12_PROBE_OK uid=" + getuid() + " pid=" + getpid());
            for (int i = 0; i + 1 < args.Length; i++)
            {
                if (args[i] == "--marker")
                {
                    try { File.WriteAllText(args[i + 1], "R12_PROBE_MARKER uid=" + getuid() + " pid=" + getpid() + "\n"); }
                    catch (Exception e) { Console.WriteLine("marker-error " + e.GetType().Name); return 3; }
                }
            }
            return 0;
        }
        [System.Runtime.InteropServices.DllImport("libc")] private static extern uint getuid();
        [System.Runtime.InteropServices.DllImport("libc")] private static extern int getpid();
    }
}
