using System;
using System.Buffers;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

internal static class SamsungTvRootAgent
{
    private const string ProtocolVersion = "SAMSUNG-TV-ROOT/1";
    private const string AllowedStagingRoot =
        "/home/owner/share/tmp/sdk_tools/";
    private const string RuntimeRoot = "/run/samsung-tv-root";
    private const int ConnectTimeoutMilliseconds = 5000;
    private const int MaximumLineBytes = 4 * 1024 * 1024;
    private const int MaximumCommandBytes = 64 * 1024;
    private const int MaximumFileBytes = 4 * 1024 * 1024;
    private const int MaximumCommandOutputBytes = 1024 * 1024;
    private const int MaximumCommandTimeoutMilliseconds = 300000;
    private const int OpenReadWrite = 2;
    private const int SignalKill = 9;
    private static string statusPath;

    public static int Main(string[] arguments)
    {
        byte[] secret = null;
        string runtimeDirectory = null;
        try
        {
            if (arguments.Length != 4)
            {
                throw new ArgumentException(
                    "usage: SamsungTvRootAgent.dll CALLBACK_IPV4 PORT TOKEN_FILE STAGING_DIRECTORY");
            }
            string stagingDirectory = ValidateStagingDirectory(arguments[3]);
            statusPath = Path.Combine(stagingDirectory, "root-agent.status");
            WriteStatus("starting");
            runtimeDirectory = PrepareRuntimeDirectory();
            int port;
            if (!int.TryParse(arguments[1], out port)
                || port < 1
                || port > 65535)
            {
                throw new ArgumentException("invalid callback port");
            }

            string tokenPath = Path.GetFullPath(arguments[2]);
            if (!tokenPath.StartsWith(stagingDirectory, StringComparison.Ordinal))
            {
                throw new ArgumentException(
                    "root-agent token is outside the staging directory");
            }
            secret = ReadAndRemoveSecret(tokenPath);
            if (secret.Length < 32)
            {
                throw new InvalidDataException(
                    "root-agent secret must contain at least 32 bytes");
            }

            int session = setsid();
            if (session < 0 && getsid(0) != getpid())
            {
                throw new InvalidOperationException(
                    "setsid failed with errno " + Marshal.GetLastWin32Error());
            }
            DetachStandardStreams();
            RunSession(
                arguments[0],
                port,
                secret,
                stagingDirectory,
                runtimeDirectory);
            WriteStatus("stopped");
            return 0;
        }
        catch (Exception exception)
        {
            WriteStatus(
                "failed "
                + exception.GetType().Name
                + ": "
                + exception.Message);
            return 1;
        }
        finally
        {
            DeleteRuntimeDirectory(runtimeDirectory);
            if (secret != null)
            {
                Zero(secret);
            }
        }
    }

    private static void RunSession(
        string host,
        int port,
        byte[] secret,
        string readableDirectory,
        string runtimeDirectory)
    {
        using (TcpClient client = new TcpClient())
        {
            Task connect = client.ConnectAsync(host, port);
            if (!connect.Wait(ConnectTimeoutMilliseconds))
            {
                throw new TimeoutException("root-agent callback timed out");
            }
            connect.GetAwaiter().GetResult();
            client.NoDelay = true;
            using (NetworkStream stream = client.GetStream())
            using (IncrementalHash hmac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA256, secret))
            {
                BufferedFrameReader reader = new BufferedFrameReader(stream);
                string hello = reader.ReadLine();
                string[] helloFields = hello.Split('\t');
                if (helloFields.Length != 2
                    || helloFields[0] != ProtocolVersion)
                {
                    throw new InvalidDataException("invalid root-agent hello");
                }
                byte[] nonce = HexDecode(helloFields[1]);
                if (nonce.Length != 32)
                {
                    throw new InvalidDataException("invalid challenge length");
                }

                string authPayload = string.Join(
                    "\t",
                    "AUTH",
                    getpid().ToString(),
                    getuid().ToString(),
                    geteuid().ToString(),
                    getgid().ToString(),
                    getegid().ToString(),
                    ReadStatusValue("CapEff"),
                    Convert.ToBase64String(
                        Encoding.UTF8.GetBytes(ReadText("/proc/self/attr/current"))));
                WriteAuthenticated(stream, hmac, nonce, authPayload);
                WriteStatus(
                    string.Format(
                        "connected pid={0} uid={1} gid={2}",
                        getpid(),
                        getuid(),
                        getgid()));

                long previousSequence = 0;
                while (true)
                {
                    string line = reader.ReadLine();
                    string payload = VerifyAuthenticated(line, hmac, nonce);
                    string[] fields = payload.Split('\t');
                    if (fields.Length < 2)
                    {
                        throw new InvalidDataException("invalid command frame");
                    }
                    long sequence;
                    if (!long.TryParse(fields[1], out sequence)
                        || sequence <= previousSequence)
                    {
                        throw new InvalidDataException(
                            "root-agent command sequence is not increasing");
                    }
                    previousSequence = sequence;

                    if (fields[0] == "PING" && fields.Length == 2)
                    {
                        WriteAuthenticated(
                            stream,
                            hmac,
                            nonce,
                            string.Join(
                                "\t",
                                "PONG",
                                fields[1],
                                getuid().ToString(),
                                geteuid().ToString(),
                                getgid().ToString(),
                                getegid().ToString()));
                        continue;
                    }
                    if (fields[0] == "SHUTDOWN" && fields.Length == 2)
                    {
                        WriteAuthenticated(
                            stream,
                            hmac,
                            nonce,
                            "BYE\t" + fields[1]);
                        return;
                    }
                    if (fields[0] == "READFILE" && fields.Length == 3)
                    {
                        byte[] pathBytes = Convert.FromBase64String(fields[2]);
                        if (pathBytes.Length == 0 || pathBytes.Length > 4096)
                        {
                            throw new InvalidDataException(
                                "invalid READFILE path length");
                        }
                        string path = Path.GetFullPath(
                            Encoding.UTF8.GetString(pathBytes));
                        if (!IsAllowedFilePath(
                                path,
                                readableDirectory,
                                runtimeDirectory))
                        {
                            throw new InvalidDataException(
                                "READFILE path is outside the allowed directories");
                        }
                        FileInfo file = new FileInfo(path);
                        if (!file.Exists
                            || file.Length < 0
                            || file.Length > MaximumFileBytes)
                        {
                            throw new InvalidDataException(
                                "READFILE payload is missing or too large");
                        }
                        byte[] data = File.ReadAllBytes(path);
                        string digest;
                        using (SHA256 sha256 = SHA256.Create())
                        {
                            digest = HexEncode(sha256.ComputeHash(data));
                        }
                        WriteAuthenticated(
                            stream,
                            hmac,
                            nonce,
                            string.Join(
                                "\t",
                                "FILE",
                                fields[1],
                                data.Length.ToString(),
                                digest));
                        stream.Write(data, 0, data.Length);
                        stream.Flush();
                        continue;
                    }
                    if (fields[0] == "WRITEFILE" && fields.Length == 5)
                    {
                        byte[] pathBytes = Convert.FromBase64String(fields[2]);
                        int length;
                        if (pathBytes.Length == 0
                            || pathBytes.Length > 4096
                            || !int.TryParse(fields[3], out length)
                            || length < 0
                            || length > MaximumFileBytes)
                        {
                            throw new InvalidDataException(
                                "invalid WRITEFILE metadata");
                        }
                        string path = Path.GetFullPath(
                            Encoding.UTF8.GetString(pathBytes));
                        if (!IsAllowedFilePath(
                                path,
                                readableDirectory,
                                runtimeDirectory))
                        {
                            throw new InvalidDataException(
                                "WRITEFILE path is outside the allowed directories");
                        }
                        byte[] data = reader.ReadExact(length);
                        string digest;
                        using (SHA256 sha256 = SHA256.Create())
                        {
                            digest = HexEncode(sha256.ComputeHash(data));
                        }
                        if (!string.Equals(
                                digest,
                                fields[4],
                                StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException(
                                "WRITEFILE payload digest mismatch");
                        }
                        using (FileStream file = new FileStream(
                            path,
                            FileMode.CreateNew,
                            FileAccess.Write,
                            FileShare.None))
                        {
                            file.Write(data, 0, data.Length);
                            file.Flush();
                        }
                        if (chmod(path, 384) != 0)
                        {
                            File.Delete(path);
                            throw new IOException(
                                "WRITEFILE chmod failed with errno "
                                + Marshal.GetLastWin32Error());
                        }
                        WriteAuthenticated(
                            stream,
                            hmac,
                            nonce,
                            string.Join(
                                "\t",
                                "WROTE",
                                fields[1],
                                length.ToString(),
                                digest));
                        continue;
                    }
                    if (fields[0] != "EXEC" || fields.Length != 4)
                    {
                        throw new InvalidDataException("unsupported command frame");
                    }

                    int timeout;
                    if (!int.TryParse(fields[2], out timeout)
                        || timeout < 100
                        || timeout > MaximumCommandTimeoutMilliseconds)
                    {
                        throw new InvalidDataException("invalid command timeout");
                    }
                    byte[] commandBytes = Convert.FromBase64String(fields[3]);
                    if (commandBytes.Length == 0
                        || commandBytes.Length > MaximumCommandBytes)
                    {
                        throw new InvalidDataException("invalid command length");
                    }
                    string command = Encoding.UTF8.GetString(commandBytes);
                    CommandResult result = Execute(command, timeout);
                    WriteResult(stream, hmac, nonce, fields[1], result);
                }
            }
        }
    }

    private static CommandResult Execute(string command, int timeout)
    {
        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = "/usr/bin/setsid";
        // One argument each, so sh -c gets the command byte for byte. A single Arguments string is split
        // with Windows rules, where a backslash stays literal unless it comes before a double quote:
        // escaping every backslash for that parser doubled each one on the way to sh (#423).
        start.ArgumentList.Add("/bin/sh");
        start.ArgumentList.Add("-c");
        start.ArgumentList.Add(command);
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;

        using (Process process = Process.Start(start))
        {
            if (process == null)
            {
                throw new InvalidOperationException("failed to start /bin/sh");
            }
            Task<CapturedOutput> output = CaptureOutput(
                process.StandardOutput.BaseStream);
            Task<CapturedOutput> error = CaptureOutput(
                process.StandardError.BaseStream);
            bool exited = process.WaitForExit(timeout);
            if (!exited)
            {
                int signalResult = kill(-process.Id, SignalKill);
                if (signalResult < 0)
                {
                    try
                    {
                        process.Kill();
                    }
                    catch
                    {
                    }
                }
                process.WaitForExit();
            }
            Task.WaitAll(output, error);
            byte[] standardError = error.Result.Data;
            if (output.Result.Truncated || error.Result.Truncated)
            {
                standardError = AppendOutputLimitNotice(
                    standardError,
                    output.Result.Truncated,
                    error.Result.Truncated);
            }
            return new CommandResult(
                exited ? process.ExitCode : 124,
                !exited,
                output.Result.Data,
                standardError);
        }
    }

    private static async Task<CapturedOutput> CaptureOutput(Stream stream)
    {
        byte[] chunk = ArrayPool<byte>.Shared.Rent(8192);
        bool truncated = false;
        try
        {
            using (MemoryStream retained = new MemoryStream())
            {
                while (true)
                {
                    int count = await stream.ReadAsync(chunk, 0, chunk.Length);
                    if (count == 0)
                    {
                        break;
                    }
                    int remaining = MaximumCommandOutputBytes - (int)retained.Length;
                    if (remaining > 0)
                    {
                        retained.Write(chunk, 0, Math.Min(count, remaining));
                    }
                    if (count > remaining)
                    {
                        truncated = true;
                    }
                }
                return new CapturedOutput(retained.ToArray(), truncated);
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(chunk);
        }
    }

    private static byte[] AppendOutputLimitNotice(
        byte[] standardError,
        bool standardOutputTruncated,
        bool standardErrorTruncated)
    {
        string streams = standardOutputTruncated && standardErrorTruncated
            ? "stdout and stderr"
            : standardOutputTruncated ? "stdout" : "stderr";
        byte[] notice = Encoding.UTF8.GetBytes(
            "\n[samsung-tv-root: " + streams + " exceeded the 1 MiB capture limit]\n");
        byte[] result = new byte[standardError.Length + notice.Length];
        Buffer.BlockCopy(standardError, 0, result, 0, standardError.Length);
        Buffer.BlockCopy(notice, 0, result, standardError.Length, notice.Length);
        return result;
    }

    private static readonly byte[] ZeroByte = { 0 };
    private static readonly byte[] TabByte = { (byte)'\t' };
    private static readonly byte[] HexAscii =
    {
        (byte)'0', (byte)'1', (byte)'2', (byte)'3', (byte)'4', (byte)'5', (byte)'6', (byte)'7',
        (byte)'8', (byte)'9', (byte)'a', (byte)'b', (byte)'c', (byte)'d', (byte)'e', (byte)'f'
    };

    private static void WriteHexAscii(byte[] digest, byte[] target, int offset)
    {
        for (int i = 0; i < digest.Length; i++)
        {
            byte value = digest[i];
            target[offset + (i * 2)] = HexAscii[value >> 4];
            target[offset + (i * 2) + 1] = HexAscii[value & 0x0F];
        }
    }

    private static void WriteAuthenticated(
        Stream stream,
        IncrementalHash hmac,
        byte[] nonce,
        string payload)
    {
        int payloadLen = Encoding.UTF8.GetByteCount(payload);
        byte[] buffer = ArrayPool<byte>.Shared.Rent(payloadLen + 66);
        try
        {
            int written = Encoding.UTF8.GetBytes(payload, 0, payload.Length, buffer, 0);
            hmac.AppendData(nonce, 0, nonce.Length);
            hmac.AppendData(ZeroByte, 0, 1);
            hmac.AppendData(buffer, 0, written);
            byte[] mac = hmac.GetHashAndReset();
            buffer[written] = (byte)'\t';
            WriteHexAscii(mac, buffer, written + 1);
            buffer[written + 65] = (byte)'\n';
            stream.Write(buffer, 0, written + 66);
            stream.Flush();
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    // Streams EXEC RESULT frames (header + chunked base64 stdout/stderr + trailer HMAC) with zero LOH allocations
    // and an 8 KiB output buffer so typical replies go out in a single TCP segment even with NoDelay = true.
    private static void WriteResult(
        Stream stream,
        IncrementalHash hmac,
        byte[] nonce,
        string sequence,
        CommandResult result)
    {
        const int RawChunk = 3072;   // exact multiple of 3 -> 4096 base64 ASCII bytes per chunk
        const int OutCapacity = 8192;
        byte[] outBuf = ArrayPool<byte>.Shared.Rent(OutCapacity);
        byte[] encodeBuf = ArrayPool<byte>.Shared.Rent(4096);
        char[] charBuf = ArrayPool<char>.Shared.Rent(4096);
        try
        {
            int outPos = 0;
            hmac.AppendData(nonce, 0, nonce.Length);
            hmac.AppendData(ZeroByte, 0, 1);

            string header = "RESULT\t" + sequence + "\t" + result.ExitCode.ToString()
                + "\t" + (result.TimedOut ? "1" : "0") + "\t";
            int headerLen = Encoding.UTF8.GetByteCount(header);
            if (headerLen <= encodeBuf.Length)
            {
                int written = Encoding.UTF8.GetBytes(header, 0, header.Length, encodeBuf, 0);
                hmac.AppendData(encodeBuf, 0, written);
                WriteBuffered(stream, outBuf, OutCapacity, ref outPos, encodeBuf, 0, written);
            }
            else
            {
                byte[] bigHeader = Encoding.UTF8.GetBytes(header);
                hmac.AppendData(bigHeader, 0, bigHeader.Length);
                WriteBuffered(stream, outBuf, OutCapacity, ref outPos, bigHeader, 0, bigHeader.Length);
            }

            WriteBase64Chunked(stream, hmac, result.StandardOutput, RawChunk, charBuf, encodeBuf, outBuf, OutCapacity, ref outPos);

            hmac.AppendData(TabByte, 0, 1);
            WriteBuffered(stream, outBuf, OutCapacity, ref outPos, TabByte, 0, 1);

            WriteBase64Chunked(stream, hmac, result.StandardError, RawChunk, charBuf, encodeBuf, outBuf, OutCapacity, ref outPos);

            byte[] mac = hmac.GetHashAndReset();
            if (outPos + 66 > OutCapacity)
            {
                stream.Write(outBuf, 0, outPos);
                outPos = 0;
            }
            outBuf[outPos] = (byte)'\t';
            WriteHexAscii(mac, outBuf, outPos + 1);
            outBuf[outPos + 65] = (byte)'\n';
            outPos += 66;
            stream.Write(outBuf, 0, outPos);
            stream.Flush();
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(outBuf);
            ArrayPool<byte>.Shared.Return(encodeBuf);
            ArrayPool<char>.Shared.Return(charBuf);
        }
    }

    private static void WriteBuffered(
        Stream stream,
        byte[] outBuf,
        int outCapacity,
        ref int outPos,
        byte[] src,
        int offset,
        int count)
    {
        if (count <= 0)
        {
            return;
        }
        if (outPos + count <= outCapacity)
        {
            Buffer.BlockCopy(src, offset, outBuf, outPos, count);
            outPos += count;
            return;
        }
        if (outPos > 0)
        {
            int space = outCapacity - outPos;
            Buffer.BlockCopy(src, offset, outBuf, outPos, space);
            stream.Write(outBuf, 0, outCapacity);
            outPos = 0;
            offset += space;
            count -= space;
        }
        while (count >= outCapacity)
        {
            stream.Write(src, offset, outCapacity);
            offset += outCapacity;
            count -= outCapacity;
        }
        if (count > 0)
        {
            Buffer.BlockCopy(src, offset, outBuf, 0, count);
            outPos = count;
        }
    }

    private static void WriteBase64Chunked(
        Stream stream,
        IncrementalHash hmac,
        byte[] data,
        int rawChunk,
        char[] charBuf,
        byte[] encodeBuf,
        byte[] outBuf,
        int outCapacity,
        ref int outPos)
    {
        if (data == null || data.Length == 0)
        {
            return;
        }
        for (int offset = 0; offset < data.Length; offset += rawChunk)
        {
            int take = Math.Min(rawChunk, data.Length - offset);
            int chars = Convert.ToBase64CharArray(data, offset, take, charBuf, 0);
            for (int i = 0; i < chars; i++)
            {
                encodeBuf[i] = (byte)charBuf[i];
            }
            hmac.AppendData(encodeBuf, 0, chars);
            WriteBuffered(stream, outBuf, outCapacity, ref outPos, encodeBuf, 0, chars);
        }
    }

    private static string VerifyAuthenticated(
        string line,
        IncrementalHash hmac,
        byte[] nonce)
    {
        int separator = line.LastIndexOf('\t');
        if (separator < 1)
        {
            throw new InvalidDataException("missing frame authenticator");
        }
        byte[] observed = HexDecode(line.Substring(separator + 1));
        byte[] expected;
        byte[] chunk = ArrayPool<byte>.Shared.Rent(8192);
        try
        {
            hmac.AppendData(nonce, 0, nonce.Length);
            hmac.AppendData(ZeroByte, 0, 1);
            int pos = 0;
            while (pos < separator)
            {
                int take = Math.Min(2048, separator - pos);
                // Avoid splitting a UTF-16 surrogate pair across chunk boundaries.
                if (pos + take < separator && char.IsHighSurrogate(line[pos + take - 1]))
                {
                    take--;
                }
                int bytes = Encoding.UTF8.GetBytes(line, pos, take, chunk, 0);
                hmac.AppendData(chunk, 0, bytes);
                pos += take;
            }
            expected = hmac.GetHashAndReset();
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(chunk);
        }
        if (observed.Length != expected.Length
            || !FixedTimeEquals(observed, expected))
        {
            throw new InvalidDataException("invalid frame authenticator");
        }
        return line.Substring(0, separator);
    }

    private sealed class BufferedFrameReader
    {
        private readonly Stream stream;
        private readonly byte[] buffer = new byte[8192];
        private int position;
        private int length;

        public BufferedFrameReader(Stream stream)
        {
            this.stream = stream;
        }

        public string ReadLine()
        {
            MemoryStream overflow = null;
            try
            {
                while (true)
                {
                    if (position >= length)
                    {
                        position = 0;
                        length = stream.Read(buffer, 0, buffer.Length);
                        if (length <= 0)
                        {
                            throw new EndOfStreamException("root-agent peer disconnected");
                        }
                    }

                    int available = length - position;
                    int newline = Array.IndexOf(buffer, (byte)'\n', position, available);
                    if (newline >= 0)
                    {
                        int segmentLength = newline - position;
                        if (overflow == null)
                        {
                            if (segmentLength > MaximumLineBytes)
                            {
                                throw new InvalidDataException("root-agent frame exceeds size limit");
                            }
                            int end = segmentLength;
                            while (end > 0 && buffer[position + end - 1] == '\r')
                            {
                                end--;
                            }
                            string line = Encoding.UTF8.GetString(buffer, position, end);
                            position = newline + 1;
                            return line;
                        }
                        if (overflow.Length + segmentLength > MaximumLineBytes)
                        {
                            throw new InvalidDataException("root-agent frame exceeds size limit");
                        }
                        if (segmentLength > 0)
                        {
                            overflow.Write(buffer, position, segmentLength);
                        }
                        position = newline + 1;
                        return Encoding.UTF8.GetString(
                            overflow.GetBuffer(),
                            0,
                            (int)overflow.Length).TrimEnd('\r');
                    }

                    if (overflow == null)
                    {
                        overflow = new MemoryStream(available * 2);
                    }
                    if (overflow.Length + available > MaximumLineBytes)
                    {
                        throw new InvalidDataException("root-agent frame exceeds size limit");
                    }
                    overflow.Write(buffer, position, available);
                    position = length;
                }
            }
            finally
            {
                if (overflow != null)
                {
                    overflow.Dispose();
                }
            }
        }

        public byte[] ReadExact(int count)
        {
            byte[] data = new byte[count];
            int offset = 0;
            if (position < length)
            {
                int buffered = Math.Min(count, length - position);
                Buffer.BlockCopy(buffer, position, data, 0, buffered);
                position += buffered;
                offset += buffered;
            }
            while (offset < count)
            {
                int read = stream.Read(data, offset, count - offset);
                if (read <= 0)
                {
                    throw new EndOfStreamException("root-agent payload was truncated");
                }
                offset += read;
            }
            return data;
        }
    }

    private static byte[] ReadAndRemoveSecret(string path)
    {
        byte[] secret;
        try
        {
            secret = Convert.FromBase64String(File.ReadAllText(path).Trim());
        }
        finally
        {
            try
            {
                File.Delete(path);
            }
            catch
            {
            }
        }
        return secret;
    }

    private static void DetachStandardStreams()
    {
        int descriptor = open("/dev/null", OpenReadWrite);
        if (descriptor < 0)
        {
            throw new InvalidOperationException(
                "open /dev/null failed with errno "
                + Marshal.GetLastWin32Error());
        }
        try
        {
            for (int target = 0; target <= 2; target++)
            {
                if (dup2(descriptor, target) < 0)
                {
                    throw new InvalidOperationException(
                        "dup2 failed with errno "
                        + Marshal.GetLastWin32Error());
                }
            }
        }
        finally
        {
            if (descriptor > 2)
            {
                close(descriptor);
            }
        }
    }

    private static string ReadText(string path)
    {
        try
        {
            return File.ReadAllText(path).Trim();
        }
        catch (Exception exception)
        {
            return "unavailable:" + exception.GetType().Name;
        }
    }

    private static string ReadStatusValue(string key)
    {
        try
        {
            foreach (string line in File.ReadAllLines("/proc/self/status"))
            {
                if (line.StartsWith(key + ":", StringComparison.Ordinal))
                {
                    return line.Substring(key.Length + 1).Trim();
                }
            }
            return "missing";
        }
        catch (Exception exception)
        {
            return "unavailable:" + exception.GetType().Name;
        }
    }

    private static string HexEncode(byte[] bytes)
    {
        StringBuilder output = new StringBuilder(bytes.Length * 2);
        foreach (byte value in bytes)
        {
            output.Append(value.ToString("x2"));
        }
        return output.ToString();
    }

    private static byte[] HexDecode(string value)
    {
        if ((value.Length & 1) != 0)
        {
            throw new InvalidDataException("invalid hexadecimal length");
        }
        byte[] output = new byte[value.Length / 2];
        for (int index = 0; index < output.Length; index++)
        {
            output[index] = Convert.ToByte(value.Substring(index * 2, 2), 16);
        }
        return output;
    }

    private static bool FixedTimeEquals(byte[] first, byte[] second)
    {
        int difference = first.Length ^ second.Length;
        int length = Math.Min(first.Length, second.Length);
        for (int index = 0; index < length; index++)
        {
            difference |= first[index] ^ second[index];
        }
        return difference == 0;
    }

    private static void Zero(byte[] bytes)
    {
        for (int index = 0; index < bytes.Length; index++)
        {
            bytes[index] = 0;
        }
    }

    private static void WriteStatus(string value)
    {
        if (string.IsNullOrEmpty(statusPath))
        {
            return;
        }
        try
        {
            File.WriteAllText(
                statusPath,
                DateTime.UtcNow.ToString("o") + " " + value + Environment.NewLine);
        }
        catch
        {
        }
    }

    private static string ValidateStagingDirectory(string value)
    {
        string path = Path.GetFullPath(value);
        if (!path.EndsWith(Path.DirectorySeparatorChar.ToString()))
        {
            path += Path.DirectorySeparatorChar;
        }
        if (!path.StartsWith(AllowedStagingRoot, StringComparison.Ordinal))
        {
            throw new ArgumentException(
                "root-agent staging directory is outside the allowed root");
        }
        return path;
    }

    private static string PrepareRuntimeDirectory()
    {
        Directory.CreateDirectory(RuntimeRoot);
        if (chmod(RuntimeRoot, 448) != 0)
        {
            throw new IOException(
                "runtime root chmod failed with errno "
                + Marshal.GetLastWin32Error());
        }
        string path = Path.Combine(RuntimeRoot, "agent-" + getpid());
        if (Directory.Exists(path))
        {
            Directory.Delete(path, true);
        }
        Directory.CreateDirectory(path);
        if (chmod(path, 448) != 0)
        {
            Directory.Delete(path, true);
            throw new IOException(
                "runtime directory chmod failed with errno "
                + Marshal.GetLastWin32Error());
        }
        return path + Path.DirectorySeparatorChar;
    }

    private static bool IsAllowedFilePath(
        string path,
        string stagingDirectory,
        string runtimeDirectory)
    {
        return path.StartsWith(stagingDirectory, StringComparison.Ordinal)
            || path.StartsWith(runtimeDirectory, StringComparison.Ordinal);
    }

    private static void DeleteRuntimeDirectory(string path)
    {
        if (string.IsNullOrEmpty(path))
        {
            return;
        }
        try
        {
            Directory.Delete(path, true);
        }
        catch
        {
        }
    }

    private sealed class CommandResult
    {
        internal readonly int ExitCode;
        internal readonly bool TimedOut;
        internal readonly byte[] StandardOutput;
        internal readonly byte[] StandardError;

        internal CommandResult(
            int exitCode,
            bool timedOut,
            byte[] standardOutput,
            byte[] standardError)
        {
            ExitCode = exitCode;
            TimedOut = timedOut;
            StandardOutput = standardOutput;
            StandardError = standardError;
        }
    }

    private sealed class CapturedOutput
    {
        internal readonly byte[] Data;
        internal readonly bool Truncated;

        internal CapturedOutput(byte[] data, bool truncated)
        {
            Data = data;
            Truncated = truncated;
        }
    }

    [DllImport("libc", SetLastError = true)]
    private static extern int setsid();

    [DllImport("libc", SetLastError = true)]
    private static extern int getsid(int processId);

    [DllImport("libc", SetLastError = true)]
    private static extern int open(string path, int flags);

    [DllImport("libc", SetLastError = true)]
    private static extern int dup2(int oldDescriptor, int newDescriptor);

    [DllImport("libc", SetLastError = true)]
    private static extern int close(int descriptor);

    [DllImport("libc", SetLastError = true)]
    private static extern int chmod(string path, int mode);

    [DllImport("libc", SetLastError = true)]
    private static extern int kill(int processId, int signalNumber);

    [DllImport("libc")]
    private static extern int getpid();

    [DllImport("libc")]
    private static extern uint getuid();

    [DllImport("libc")]
    private static extern uint geteuid();

    [DllImport("libc")]
    private static extern uint getgid();

    [DllImport("libc")]
    private static extern uint getegid();
}
