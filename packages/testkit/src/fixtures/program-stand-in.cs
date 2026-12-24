using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class ProgramStandIn
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll")]
    static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] info, int length);

    [DllImport("kernel32.dll")]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    static string RawArguments()
    {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        return end <= 0 ? "" : line.Substring(end).Trim();
    }

    static int Main()
    {
        byte[] limits = new byte[144];
        BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (!SetInformationJobObject(job, 9, limits, limits.Length) || !AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle))
        {
            Console.Error.WriteLine("stand-in: could not tie the script to this process");
            return 125;
        }

        string[] target = File.ReadAllLines(Process.GetCurrentProcess().MainModule.FileName + ".target", Encoding.UTF8);
        ProcessStartInfo start = new ProcessStartInfo(target[0], "\"" + target[1] + "\" " + RawArguments());
        start.UseShellExecute = false;
        using (Process script = Process.Start(start))
        {
            script.WaitForExit();
            return script.ExitCode;
        }
    }
}
