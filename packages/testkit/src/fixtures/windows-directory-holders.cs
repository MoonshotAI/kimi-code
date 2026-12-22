using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

// Prints the processes whose current directory is args[0] or inside it.
// A process keeps a handle to its current directory, and Windows then refuses to delete it.
public static class WindowsDirectoryHolders {
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicInformation {
        public IntPtr ExitStatus, Peb, Affinity, Priority, Pid, Parent;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
    [DllImport("kernel32.dll")]
    private static extern bool IsWow64Process(IntPtr process, out bool wow64);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(IntPtr process, int kind, ref BasicInformation info, int size, out int used);

    private const uint QueryAndRead = 0x0400 | 0x0010;
    // Offsets of the 64-bit PEB and RTL_USER_PROCESS_PARAMETERS.
    private const int Parameters = 0x20, CurrentDirectory = 0x38;

    public static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        string root = args[0].TrimEnd('\\');
        foreach (Process process in Process.GetProcesses()) {
            using (process) {
                IntPtr handle = OpenProcess(QueryAndRead, false, process.Id);
                if (handle == IntPtr.Zero) continue;
                try {
                    string cwd = ReadCurrentDirectory(handle);
                    if (cwd == null) continue;
                    cwd = cwd.TrimEnd('\\');
                    if (!cwd.Equals(root, StringComparison.OrdinalIgnoreCase) &&
                        !cwd.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) continue;
                    Console.WriteLine(process.Id + "@" + process.StartTime.ToFileTimeUtc() + "\t" + process.ProcessName + "\t" + cwd);
                } catch (InvalidOperationException) {
                } catch (System.ComponentModel.Win32Exception) {
                } finally {
                    CloseHandle(handle);
                }
            }
        }
        return 0;
    }

    private static string ReadCurrentDirectory(IntPtr process) {
        bool wow64;
        if (!IsWow64Process(process, out wow64) || wow64) return null;
        var info = new BasicInformation();
        int used;
        if (NtQueryInformationProcess(process, 0, ref info, Marshal.SizeOf(info), out used) != 0 || info.Peb == IntPtr.Zero) return null;
        byte[] pointer = Read(process, new IntPtr(info.Peb.ToInt64() + Parameters), 8);
        if (pointer == null) return null;
        byte[] path = Read(process, new IntPtr(BitConverter.ToInt64(pointer, 0) + CurrentDirectory), 16);
        if (path == null) return null;
        byte[] text = Read(process, new IntPtr(BitConverter.ToInt64(path, 8)), BitConverter.ToUInt16(path, 0));
        return text == null ? null : Encoding.Unicode.GetString(text);
    }

    private static byte[] Read(IntPtr process, IntPtr address, int size) {
        var buffer = new byte[size];
        IntPtr read;
        return ReadProcessMemory(process, address, buffer, new IntPtr(size), out read) && read.ToInt64() == size ? buffer : null;
    }
}
