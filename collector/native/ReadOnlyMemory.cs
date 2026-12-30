// Read-only memory access helper, compiled by readmem.ps1 via Add-Type.
// Zero npm dependencies.
//
// Hard constraints (verified file-by-file by collector/selfcheck.mjs):
//   1. The process handle is opened with read + limited-query access bits only
//      (0x0010 | 0x1000 = 0x1010). No write/control bit is ever requested, so the
//      handle cannot be used to modify the target process.
//   2. Only four kernel32 entry points plus one ntdll query entry point are declared
//      here. Entry points that modify the target (memory writes, remote allocation,
//      remote threads) do not exist in this file - see the deny list in selfcheck.mjs.
//   3. NtQueryObject(ObjectBasicInformation) reads back the access mask that was
//      actually granted, so the read-only claim can be proven at runtime.
//
// NOTE: this file is intentionally ASCII-only. Windows PowerShell 5.1 compiles it
// with the legacy C# compiler, which mis-decodes non-ASCII comments without a BOM.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace TennoLedger.Collector
{
    public static class Native
    {
        // Access bits: read memory + limited information query
        public const uint PROCESS_VM_READ = 0x0010;
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        public const uint READ_ONLY_ACCESS = PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION;

        // Region state / protection constants
        public const uint MEM_COMMIT = 0x1000;
        public const uint PAGE_NOACCESS = 0x01;
        public const uint PAGE_GUARD = 0x100;

        [StructLayout(LayoutKind.Sequential)]
        public struct MEMORY_BASIC_INFORMATION
        {
            public IntPtr BaseAddress;
            public IntPtr AllocationBase;
            public uint AllocationProtect;
            public IntPtr RegionSize;
            public uint State;
            public uint Protect;
            public uint Type;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct OBJECT_BASIC_INFORMATION
        {
            public uint Attributes;
            public uint AccessMask;
            public uint HandleCount;
            public uint PointerCount;
            public uint PagedPoolUsage;
            public uint NonPagedPoolUsage;
            public uint Reserved1;
            public uint Reserved2;
            public uint Reserved3;
            public uint NameInformationLength;
            public uint TypeInformationLength;
            public uint SecurityDescriptorLength;
            public long CreateTime;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool ReadProcessMemory(
            IntPtr hProcess,
            IntPtr lpBaseAddress,
            byte[] lpBuffer,
            IntPtr nSize,
            out IntPtr lpNumberOfBytesRead);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern int VirtualQueryEx(
            IntPtr hProcess,
            IntPtr lpAddress,
            out MEMORY_BASIC_INFORMATION lpBuffer,
            IntPtr dwLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        [DllImport("ntdll.dll")]
        public static extern int NtQueryObject(
            IntPtr hObject,
            int objectInformationClass,
            ref OBJECT_BASIC_INFORMATION info,
            int length,
            out int returnLength);
    }

    public class ScanResult
    {
        public List<long> Matches = new List<long>();
        public long BytesScanned;
        public long RegionsScanned;
        public long RegionsSkipped;
        public bool Truncated;
    }

    public static class ReadOnlyMemory
    {
        private const int ObjectBasicInformation = 0;

        /// <summary>Open a read-only handle; IntPtr.Zero on failure.</summary>
        public static IntPtr Open(int pid)
        {
            return Native.OpenProcess(Native.READ_ONLY_ACCESS, false, pid);
        }

        /// <summary>Access mask actually granted to the handle; 0 on failure.</summary>
        public static uint GrantedAccess(IntPtr handle)
        {
            if (handle == IntPtr.Zero) return 0;
            Native.OBJECT_BASIC_INFORMATION info = new Native.OBJECT_BASIC_INFORMATION();
            int ret;
            int status = Native.NtQueryObject(
                handle,
                ObjectBasicInformation,
                ref info,
                Marshal.SizeOf(typeof(Native.OBJECT_BASIC_INFORMATION)),
                out ret);
            return status == 0 ? info.AccessMask : 0;
        }

        public static void Close(IntPtr handle)
        {
            if (handle != IntPtr.Zero) Native.CloseHandle(handle);
        }

        /// <summary>Read a block of memory; null on failure.</summary>
        public static byte[] Read(IntPtr handle, long address, int size)
        {
            if (handle == IntPtr.Zero || size <= 0 || size > (1 << 26)) return null;
            byte[] buffer = new byte[size];
            IntPtr read;
            bool ok = Native.ReadProcessMemory(handle, (IntPtr)address, buffer, (IntPtr)size, out read);
            if (!ok) return null;
            int got = (int)read.ToInt64();
            if (got <= 0) return null;
            if (got == size) return buffer;
            byte[] trimmed = new byte[got];
            Array.Copy(buffer, trimmed, got);
            return trimmed;
        }

        private static bool IsReadable(uint protect)
        {
            if ((protect & Native.PAGE_GUARD) != 0) return false;
            uint baseProtect = protect & 0xFF;
            if (baseProtect == Native.PAGE_NOACCESS) return false;
            // 0x02 read-only, 0x04 read-write, 0x08 copy-on-write, 0x20/0x40/0x80 executable+readable
            return baseProtect == 0x02 || baseProtect == 0x04 || baseProtect == 0x08
                || baseProtect == 0x20 || baseProtect == 0x40 || baseProtect == 0x80;
        }

        /// <summary>Scan [start, end) for a byte pattern (read-only).</summary>
        public static ScanResult Scan(
            IntPtr handle,
            byte[] pattern,
            long start,
            long end,
            int maxMatches,
            int chunkSize,
            long maxBytes)
        {
            ScanResult result = new ScanResult();
            if (handle == IntPtr.Zero || pattern == null || pattern.Length == 0) return result;
            if (chunkSize < 4096) chunkSize = 4096;
            if (end <= start) end = long.MaxValue;

            int infoSize = Marshal.SizeOf(typeof(Native.MEMORY_BASIC_INFORMATION));
            long addr = start;
            int overlap = pattern.Length - 1;

            while (addr < end && result.Matches.Count < maxMatches && !result.Truncated)
            {
                Native.MEMORY_BASIC_INFORMATION mbi;
                int ret = Native.VirtualQueryEx(handle, (IntPtr)addr, out mbi, (IntPtr)infoSize);
                if (ret == 0) break;

                long regionBase = mbi.BaseAddress.ToInt64();
                long regionSize = mbi.RegionSize.ToInt64();
                if (regionSize <= 0)
                {
                    addr += 0x1000;
                    continue;
                }
                long regionEnd = regionBase + regionSize;
                if (regionEnd <= addr) break;

                if (mbi.State != Native.MEM_COMMIT || !IsReadable(mbi.Protect))
                {
                    result.RegionsSkipped++;
                    addr = regionEnd;
                    continue;
                }

                result.RegionsScanned++;
                long cursor = regionBase;
                byte[] carry = new byte[0];
                while (cursor < regionEnd && result.Matches.Count < maxMatches && !result.Truncated)
                {
                    int want = (int)Math.Min(chunkSize, regionEnd - cursor);
                    byte[] chunk = Read(handle, cursor, want);
                    if (chunk == null)
                    {
                        cursor += want;
                        carry = new byte[0];
                        continue;
                    }

                    byte[] hay = chunk;
                    long hayBase = cursor;
                    if (carry.Length > 0)
                    {
                        hay = new byte[carry.Length + chunk.Length];
                        Array.Copy(carry, 0, hay, 0, carry.Length);
                        Array.Copy(chunk, 0, hay, carry.Length, chunk.Length);
                        hayBase = cursor - carry.Length;
                    }

                    int idx = 0;
                    while (idx <= hay.Length - pattern.Length)
                    {
                        int found = Array.IndexOf(hay, pattern[0], idx, hay.Length - idx);
                        if (found < 0 || found > hay.Length - pattern.Length) break;
                        bool same = true;
                        for (int i = 1; i < pattern.Length; i++)
                        {
                            if (hay[found + i] != pattern[i]) { same = false; break; }
                        }
                        if (same)
                        {
                            result.Matches.Add(hayBase + found);
                            if (result.Matches.Count >= maxMatches) break;
                        }
                        idx = found + 1;
                    }

                    result.BytesScanned += chunk.Length;
                    if (result.BytesScanned > maxBytes)
                    {
                        result.Truncated = true;
                        break;
                    }

                    int keep = Math.Min(overlap, chunk.Length);
                    carry = new byte[keep];
                    Array.Copy(chunk, chunk.Length - keep, carry, 0, keep);
                    cursor += chunk.Length;
                }

                addr = regionEnd;
            }

            return result;
        }
    }
}
