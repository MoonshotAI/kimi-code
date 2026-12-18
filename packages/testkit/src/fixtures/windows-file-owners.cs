using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WindowsFileOwners {
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessKey {
        public uint Pid;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessInfo {
        public ProcessKey Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string App;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public uint Type, Status, Session;
        [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint RmStartSession(out uint session, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint RmRegisterResources(uint session, uint count, string[] paths,
        uint applications, IntPtr processes, uint services, IntPtr names);
    [DllImport("rstrtmgr.dll")]
    private static extern uint RmGetList(uint session, out uint needed, ref uint count,
        [Out] ProcessInfo[] entries, ref uint rebootReasons);
    [DllImport("rstrtmgr.dll")]
    private static extern uint RmEndSession(uint session);

    private static void Check(uint status) {
        if (status != 0) throw new System.ComponentModel.Win32Exception((int)status);
    }

    public static string[] Query(string path) {
        uint session;
        Check(RmStartSession(out session, 0, new StringBuilder(33)));
        try {
            Check(RmRegisterResources(session, 1, new[] { path }, 0, IntPtr.Zero, 0, IntPtr.Zero));
            uint count = 0, needed, reasons = 0;
            ProcessInfo[] entries = null;
            for (int attempt = 0; attempt < 4; attempt++) {
                uint status = RmGetList(session, out needed, ref count, entries, ref reasons);
                if (status == 234) {
                    count = needed;
                    entries = new ProcessInfo[count];
                    continue;
                }
                Check(status);
                var result = new List<string>();
                for (int i = 0; i < count; i++) {
                    ProcessKey process = entries[i].Process;
                    long ticks = ((long)process.Created.dwHighDateTime << 32) | (uint)process.Created.dwLowDateTime;
                    result.Add(process.Pid + "@" + ticks);
                }
                return result.ToArray();
            }
            throw new InvalidOperationException("The resource users changed during enumeration.");
        } finally {
            RmEndSession(session);
        }
    }
}
