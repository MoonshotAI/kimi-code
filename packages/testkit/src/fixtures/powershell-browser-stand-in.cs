using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

static class PowerShellBrowserStandIn
{
    const string LogVariable = "TESTKIT_SYSTEM_BROWSER_LOG";
    const string Unrecognized = "The testkit PowerShell stand-in cannot tell what this command opens: ";

    static int Main(string[] args)
    {
        string log = Environment.GetEnvironmentVariable(LogVariable);
        string script = EncodedScript(args);
        if (!string.IsNullOrEmpty(log) && script != null && Regex.IsMatch(script, @"\bStart-Process\b", RegexOptions.IgnoreCase))
        {
            string target = StartedTarget(script);
            bool recognized = !string.IsNullOrEmpty(target);
            string line = recognized ? target : Unrecognized + Regex.Replace(script, @"\s+", " ");
            if (!recognized) Console.Error.WriteLine(line);
            try
            {
                File.AppendAllText(log, line + "\n");
                return recognized ? 0 : 1;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("The testkit PowerShell stand-in could not record " + line + " in " + log + ": " + error.Message);
                return 1;
            }
        }
        return RunRealPowerShell();
    }

    static string EncodedScript(string[] args)
    {
        int at = Array.FindIndex(args, arg => arg.Equals("-EncodedCommand", StringComparison.OrdinalIgnoreCase));
        if (at < 0 || at + 1 >= args.Length) return null;
        try
        {
            return Encoding.Unicode.GetString(Convert.FromBase64String(args[at + 1]));
        }
        catch (FormatException)
        {
            return null;
        }
    }

    static string StartedTarget(string script)
    {
        Match started = Regex.Match(script, @"\bStart-Process\s+(?:-FilePath\s+)?(?:'(?<text>(?:[^']|'')*)'|\$env:(?<variable>\w+))", RegexOptions.IgnoreCase);
        if (!started.Success) return null;
        Group variable = started.Groups["variable"];
        return variable.Success ? Environment.GetEnvironmentVariable(variable.Value) : started.Groups["text"].Value.Replace("''", "'");
    }

    static int RunRealPowerShell()
    {
        string real = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        ProcessStartInfo start = new ProcessStartInfo(real, ArgumentsAfterProgram(Environment.CommandLine));
        start.UseShellExecute = false;
        using (Process child = Process.Start(start))
        {
            child.WaitForExit();
            return child.ExitCode;
        }
    }

    static string ArgumentsAfterProgram(string commandLine)
    {
        int end = commandLine.StartsWith("\"") ? commandLine.IndexOf('"', 1) + 1 : commandLine.IndexOfAny(new[] { ' ', '\t' });
        return end <= 0 || end >= commandLine.Length ? "" : commandLine.Substring(end).TrimStart(' ', '\t');
    }
}
