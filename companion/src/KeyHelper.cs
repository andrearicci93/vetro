using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace KeyHelper
{
    // TEEC client probe for the Samsung SWU trusted application, 32-bit ARM Tizen.
    // v8: Tizen 10 SWUTrustZoneClient::generatePassphrase sets paramTypes=0x00030E0D
    // (p0 input memref, p1 output memref, p2 VALUE_INOUT) and puts its bool hardware-key
    // flag in p2.a. v6 passed p2.a=0 only, which decrypts OpenAPI but not items.
    // v6: on 2026/Tizen 10 boards the TA answers GENERIC to commands 1-3 with the 416-byte
    // items blob; newer firmware may expect a different blob (OpenAPI 80 B) or command.
    // So we sweep: for each passphrase file, for login USER then PUBLIC, for cmd 3,1,2, all ABI
    // shapes (cmd 3) / probe shapes (1,2). We also drop to owner:users (uid 5001, gid 100)
    // because the 2026 TA may refuse uid 0.
    // All TEEC structures live in unmanaged memory: the library keeps pointers
    // into them (Context/Session implementation, SharedMemory bookkeeping) and
    // memrefs must point at the registered TEEC_SharedMemory structures.
    internal static class Program
    {
        const uint TeecLoginPublic = 0;
        const uint TeecLoginUser = 1;
        const uint TeecNone = 0x00;
        const uint TeecValueInOut = 0x03;
        const uint TeecMemRefPartialInput = 0x0D;
        const uint TeecMemRefPartialOutput = 0x0E;
        const uint TeecMemRefPartialInOut = 0x0F;
        const uint TeecMemInput = 1;
        const uint TeecMemOutput = 2;
        const uint BufferSize = 0x10000;
        const uint CommandGeneratePassphrase = 3;
        const uint OwnerGid = 100;   // users
        const uint OwnerUid = 5001;  // owner

        static readonly string[] BlobPaths = new[]
        {
            "/usr/share/org.tizen.tv.swu/OpenAPIAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/itemsAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/itemsSubModelAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/OpenAPISubmodelAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/woc/itemsAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/woc/itemsSubModelAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/woc/OpenAPIAESPassphraseEncrypted.txt",
            "/usr/share/org.tizen.tv.swu/woc/OpenAPISubmodelAESPassphraseEncrypted.txt",
        };

        // Extend key extraction to other models: also sweep every *Passphrase*.txt file
        // present in the SWU directory (newer/older boards may use additional blob names).
        static string[] DiscoverBlobs()
        {
            var list = new System.Collections.Generic.List<string>();
            foreach (string p in BlobPaths) if (File.Exists(p)) list.Add(p);
            try
            {
                string dir = "/usr/share/org.tizen.tv.swu";
                if (Directory.Exists(dir))
                {
                    string[] extra = Directory.GetFiles(dir, "*Passphrase*.txt", SearchOption.AllDirectories);
                    Array.Sort(extra, StringComparer.Ordinal);
                    foreach (string p in extra)
                        if (p.EndsWith("PassphraseEncrypted.txt", StringComparison.OrdinalIgnoreCase) && !list.Contains(p)) list.Add(p);
                }
            }
            catch { }
            return list.ToArray();
        }

        // Unmanaged layout for 32-bit ARM (ILP32).
        const int ContextSize = 4;
        const int SessionSize = 4;
        const int SharedMemorySize = 36;   // buffer, size, flags, impl{next,prev,context,ctximpl,flags,id}
        const int UuidSize = 16;
        const int OperationSize = 64;      // 60 legacy / 56 modern, 64 allocated for safety
        const int OriginSize = 4;

        [DllImport("libc", SetLastError = true)]
        static extern int setgid(uint gid);
        [DllImport("libc", SetLastError = true)]
        static extern int setuid(uint uid);
        [DllImport("libc")]
        static extern uint getuid();

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate uint InitializeContextFn(string name, IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate uint AllocateSharedMemoryFn(IntPtr context, IntPtr memory);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate void ReleaseSharedMemoryFn(IntPtr memory);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate uint OpenSessionFn(IntPtr context, IntPtr session, IntPtr uuid, uint login,
            IntPtr connectionData, IntPtr operation, IntPtr origin);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate void CloseSessionFn(IntPtr session);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate void FinalizeContextFn(IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        delegate uint InvokeCommandFn(IntPtr session, uint command, IntPtr operation, IntPtr origin);

        struct Variant
        {
            public string Name;
            public int Size;
            public uint Types;
            public uint P2;
        }

        // Tizen 10 SWU shapes: p2=3 VALUE_INOUT, p2.a=hardware-key bool (0 OpenAPI, 1 items?).
        static readonly Variant[] AllVariants = new[]
        {
            new Variant { Name = "t10/input-output", Size = 60, Types = TeecMemRefPartialInput | (TeecMemRefPartialOutput << 8) },
            new Variant { Name = "t10-modern/input-output", Size = 56, Types = TeecMemRefPartialInput | (TeecMemRefPartialOutput << 8) },
            new Variant { Name = "legacy/inout", Size = 60, Types = TypeMask(TeecMemRefPartialInOut, TeecMemRefPartialInOut) },
            new Variant { Name = "legacy/input-output", Size = 60, Types = TypeMask(TeecMemRefPartialInput, TeecMemRefPartialOutput) },
            new Variant { Name = "modern/input-output", Size = 56, Types = TypeMask(TeecMemRefPartialInput, TeecMemRefPartialOutput) },
            new Variant { Name = "legacy/inout-output", Size = 60, Types = TypeMask(TeecMemRefPartialInOut, TeecMemRefPartialOutput) },
            new Variant { Name = "modern/inout", Size = 56, Types = TypeMask(TeecMemRefPartialInOut, TeecMemRefPartialInOut) },
            new Variant { Name = "legacy/input-output-hw", Size = 60, Types = TypeMask(TeecMemRefPartialInput, TeecMemRefPartialOutput), P2 = 1 },
            new Variant { Name = "modern/input-output-hw", Size = 56, Types = TypeMask(TeecMemRefPartialInput, TeecMemRefPartialOutput), P2 = 1 },
            new Variant { Name = "legacy/inout-hw", Size = 60, Types = TypeMask(TeecMemRefPartialInOut, TeecMemRefPartialInOut), P2 = 1 },
            new Variant { Name = "modern/inout-hw", Size = 56, Types = TypeMask(TeecMemRefPartialInOut, TeecMemRefPartialInOut), P2 = 1 },
        };
        static readonly Variant[] ProbeVariants = new[] { AllVariants[0], AllVariants[2], AllVariants[7], AllVariants[9] }; // t10 + legacy/inout + hw

        static InitializeContextFn initialize;
        static AllocateSharedMemoryFn allocate;
        static ReleaseSharedMemoryFn release;
        static OpenSessionFn open;
        static CloseSessionFn close;
        static FinalizeContextFn finalize;
        static InvokeCommandFn invoke;
        static IntPtr context, session, input, output, uuid, operation, origin, inputBuffer, outputBuffer;

        public static int Run(string[] args)
        {
            bool drop = true;
            foreach (string arg in args)
                if (arg == "--no-drop") drop = false;

            if (drop && getuid() == 0)
            {
                if (setgid(OwnerGid) != 0 || setuid(OwnerUid) != 0)
                    Console.WriteLine("WARN setuid/setgid failed, continuing as uid " + getuid());
                else
                    Console.WriteLine("DROPPED to uid=" + getuid() + " (owner)");
            }

            IntPtr library;
            try { library = LoadTeec(); }
            catch (Exception e) { Console.WriteLine("ERROR cannot load libteec.so: " + e.Message); return 3; }

            initialize = Get<InitializeContextFn>(library, "TEEC_InitializeContext");
            allocate = Get<AllocateSharedMemoryFn>(library, "TEEC_AllocateSharedMemory");
            release = Get<ReleaseSharedMemoryFn>(library, "TEEC_ReleaseSharedMemory");
            open = Get<OpenSessionFn>(library, "TEEC_OpenSession");
            close = Get<CloseSessionFn>(library, "TEEC_CloseSession");
            finalize = Get<FinalizeContextFn>(library, "TEEC_FinalizeContext");
            invoke = Get<InvokeCommandFn>(library, "TEEC_InvokeCommand");

            context = Marshal.AllocHGlobal(ContextSize);
            session = Marshal.AllocHGlobal(SessionSize);
            input = Marshal.AllocHGlobal(SharedMemorySize);
            output = Marshal.AllocHGlobal(SharedMemorySize);
            uuid = Marshal.AllocHGlobal(UuidSize);
            operation = Marshal.AllocHGlobal(OperationSize);
            origin = Marshal.AllocHGlobal(OriginSize);
            bool contextReady = false, inputReady = false, outputReady = false;
            int total = 0;
            try
            {
                Zero(context, ContextSize); Zero(session, SessionSize);
                Zero(input, SharedMemorySize); Zero(output, SharedMemorySize);
                Zero(uuid, UuidSize); Zero(operation, OperationSize); Zero(origin, OriginSize);

                uint result = initialize(null, context);
                if (result != 0) { Console.WriteLine("ERROR TEEC_InitializeContext 0x" + result.ToString("x8")); return 4; }
                contextReady = true;

                uint flags = TeecMemInput | TeecMemOutput;
                Marshal.WriteInt32(input, 4, (int)BufferSize);
                Marshal.WriteInt32(input, 8, (int)flags);
                result = allocate(context, input);
                inputBuffer = Marshal.ReadIntPtr(input, 0);
                if (result != 0 || inputBuffer == IntPtr.Zero) { Console.WriteLine("ERROR AllocateSharedMemory input 0x" + result.ToString("x8")); return 4; }
                inputReady = true;
                Marshal.WriteInt32(output, 4, (int)BufferSize);
                Marshal.WriteInt32(output, 8, (int)flags);
                result = allocate(context, output);
                outputBuffer = Marshal.ReadIntPtr(output, 0);
                if (result != 0 || outputBuffer == IntPtr.Zero) { Console.WriteLine("ERROR AllocateSharedMemory output 0x" + result.ToString("x8")); return 4; }
                outputReady = true;

                // UUID 22222221-0000-0000-0000-000000000001, little-endian fields.
                Marshal.WriteByte(uuid, 0, 0x21); Marshal.WriteByte(uuid, 1, 0x22);
                Marshal.WriteByte(uuid, 2, 0x22); Marshal.WriteByte(uuid, 3, 0x22);
                for (int i = 4; i < 15; i++) Marshal.WriteByte(uuid, i, 0);
                Marshal.WriteByte(uuid, 15, 0x01);

                foreach (string blobPath in DiscoverBlobs())
                {
                    byte[] blob;
                    try { blob = File.ReadAllBytes(blobPath); }
                    catch (Exception e) { Console.WriteLine("SKIP " + blobPath + ": " + e.Message); continue; }
                    if (blob.Length == 0 || blob.Length > BufferSize) { Console.WriteLine("SKIP " + blobPath + ": bad size " + blob.Length); continue; }
                    Console.WriteLine("BLOB " + blobPath + " " + blob.Length + " bytes");
                    Marshal.Copy(blob, 0, inputBuffer, blob.Length);

                    total += Sweep(blobPath, blob.Length);
                }

                if (total > 0) { Console.WriteLine("DONE_TOTAL " + total); return 0; }
                Console.WriteLine("ERROR no blob/command/login variant returned data");
                return 6;
            }
            finally
            {
                if (release != null)
                {
                    if (inputReady) release(input);
                    if (outputReady) release(output);
                }
                if (contextReady) finalize(context);
                Marshal.FreeHGlobal(input);
                Marshal.FreeHGlobal(output);
                Marshal.FreeHGlobal(context);
                Marshal.FreeHGlobal(session);
                Marshal.FreeHGlobal(uuid);
                Marshal.FreeHGlobal(operation);
                Marshal.FreeHGlobal(origin);
            }
        }

        // Sweep login USER then PUBLIC; command IDs 3,1,2 (4-8 are NOT_IMPLEMENTED on 2026 TAs).
        // v7: does NOT stop at the first success; prints every HEX and continues.
        static int Sweep(string blobLabel, int blobLength)
        {
            int successes = 0;
            uint[] logins = { TeecLoginUser, TeecLoginPublic };
            string[] loginNames = { "USER", "PUBLIC" };
            uint[] commands = { 3, 1, 2 };
            for (int li = 0; li < logins.Length; li++)
            {
                Console.WriteLine("SWEEP login=" + loginNames[li] + " blob=" + Path.GetFileName(blobLabel));
                foreach (uint cmd in commands)
                {
                    uint result = open(context, session, uuid, logins[li], IntPtr.Zero, IntPtr.Zero, origin);
                    if (result != 0)
                    {
                        Console.WriteLine("OPEN login=" + loginNames[li] + " cmd=" + cmd + " -> 0x" + result.ToString("x8") + " origin 0x" + ReadU32(origin).ToString("x8"));
                        continue;
                    }
                    Variant[] variants = (cmd == CommandGeneratePassphrase) ? AllVariants : ProbeVariants;
                    foreach (var variant in variants)
                    {
                        Zero(outputBuffer, (int)BufferSize);
                        BuildOperation(operation, variant, input, output, blobLength);
                        result = invoke(session, cmd, operation, origin);
                        uint originValue = ReadU32(origin);
                        uint returned = ReadU32(operation, 36);
                        if (returned == 0) returned = ReadU32(operation, 24);
                        Console.WriteLine("TRY cmd=" + cmd + " login=" + loginNames[li] + " blob=" + Path.GetFileName(blobLabel) + " " + variant.Name + " -> 0x" + result.ToString("x8") +
                            " origin 0x" + originValue.ToString("x8") + " len " + returned);
                        if (result == 0 && returned > 0 && returned <= BufferSize)
                        {
                            EmitResult(outputBuffer, returned, "cmd=" + cmd + " login=" + loginNames[li] + " blob=" + Path.GetFileName(blobLabel) + " " + variant.Name);
                            successes++;
                        }
                    }
                    close(session);
                }
            }
            return successes;
        }

        static void EmitResult(IntPtr outputBuffer, uint returned, string how)
        {
            var plain = new byte[returned];
            Marshal.Copy(outputBuffer, plain, 0, (int)returned);
            var hex = new StringBuilder((int)returned * 2);
            foreach (byte b in plain) hex.Append(b.ToString("x2"));
            var text = new StringBuilder((int)returned);
            foreach (byte b in plain) text.Append(b >= 32 && b < 127 ? (char)b : '.');
            Console.WriteLine("ABI " + how);
            Console.WriteLine("RESULT_LEN " + returned);
            Console.WriteLine("TEXT " + text);
            Console.WriteLine("HEX " + hex);
            Console.WriteLine("DONE");
        }

        static uint TypeMask(uint p0, uint p1)
        {
            return p0 | (p1 << 8) | (TeecValueInOut << 16) | (TeecNone << 24);
        }

        static void BuildOperation(IntPtr operation, Variant variant, IntPtr input, IntPtr output, int inputLength)
        {
            Zero(operation, OperationSize);
            Marshal.WriteInt32(operation, 4, (int)variant.Types);
            Marshal.WriteIntPtr(operation, 8, input);
            Marshal.WriteInt32(operation, 12, inputLength);
            Marshal.WriteInt32(operation, 16, 0);
            Marshal.WriteIntPtr(operation, 20, output);
            Marshal.WriteInt32(operation, 24, (int)BufferSize);
            Marshal.WriteInt32(operation, 28, 0);
            Marshal.WriteInt32(operation, 32, (int)variant.P2);
            Marshal.WriteInt32(operation, 36, 0);
        }

        static uint ReadU32(IntPtr address) { return (uint)Marshal.ReadInt32(address); }
        static uint ReadU32(IntPtr address, int offset) { return (uint)Marshal.ReadInt32(address, offset); }

        static void Zero(IntPtr address, int length) { Marshal.Copy(new byte[length], 0, address, length); }

        static T Get<T>(IntPtr library, string name) where T : Delegate
        {
            IntPtr address = NativeLibrary.GetExport(library, name);
            if (address == IntPtr.Zero) throw new EntryPointNotFoundException(name);
            return Marshal.GetDelegateForFunctionPointer<T>(address);
        }

        static IntPtr LoadTeec()
        {
            string[] candidates = { "/usr/lib/libteec.so", "libteec.so", "/usr/lib/libteec_trustware.so" };
            Exception last = null;
            foreach (string candidate in candidates)
            {
                try { return NativeLibrary.Load(candidate); }
                catch (Exception e) { last = e; }
            }
            throw last ?? new DllNotFoundException("libteec.so");
        }
    }
}
