using System;
using System.Diagnostics;
using System.IO;

internal static class RestartWorkbench
{
    private static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string python = Path.Combine(root, @".venv\Scripts\python.exe");
        if (!File.Exists(python))
        {
            python = Environment.GetEnvironmentVariable("MACHINE_DASHBOARD_PYTHON") ?? "python";
        }
        var start = new ProcessStartInfo
        {
            FileName = python,
            Arguments = "\"" + Path.Combine(root, @"src\restart_workbench.py") + "\"",
            WorkingDirectory = root,
            UseShellExecute = false
        };
        try
        {
            using (Process child = Process.Start(start))
            {
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
