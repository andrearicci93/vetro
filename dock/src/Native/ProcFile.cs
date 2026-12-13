using System;
using System.Runtime.InteropServices;
using System.Text;

namespace Launcher.Native
{
    internal sealed class ProcFile
    {
        private const int EINTR = 4;
        public const int MaxBytes = 64 * 1024;
        private byte[] _buf = new byte[4096];

        public string ReadText(string path)
        {
            int fd;
            do fd = Libc.open(path, Libc.O_RDONLY | Libc.O_CLOEXEC); while (fd < 0 && Marshal.GetLastWin32Error() == EINTR);
            if (fd < 0) return "";
            try
            {
                int len = 0;
                while (len <= MaxBytes)
                {
                    if (len == _buf.Length)
                        Array.Resize(ref _buf, Math.Min(_buf.Length * 2, MaxBytes + 1));
                    long got = (long)Libc.read(fd, ref _buf[len], (UIntPtr)(uint)(_buf.Length - len));
                    if (got < 0)
                    {
                        if (Marshal.GetLastWin32Error() == EINTR) continue;
                        return "";
                    }
                    if (got == 0) return Encoding.UTF8.GetString(_buf, 0, len);
                    len += (int)got;
                }
                return "";
            }
            finally { Libc.close(fd); }
        }
    }
}
